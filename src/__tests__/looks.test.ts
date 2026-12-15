// The three looks (docs/design-directions.md): the cookie that picks one, and what their stylesheet may and may not do.
// No browser draws here, so the stylesheet is compiled and read as rules.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileString } from "sass";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOOKS, LOOK_COOKIE, LOOK_THEME_COLOR, parseLook } from "@/site/look";
import { siteViewport, viewportFor } from "@/site/viewport";
import { rulesOf, type Rule } from "./compiled-css";

const cookieJar = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "look" && cookieJar.value !== undefined ? { name, value: cookieJar.value } : undefined) }),
}));

// The looks are section 17 of the theme, which carries its own helpers, so it compiles alone
const theme = readFileSync(resolve(process.cwd(), "src/styles/theme.scss"), "utf8");
const section = theme.slice(theme.indexOf("// 17. THE THREE LOOKS"));
const stylesheet = rulesOf(compileString(section).css);

/** A rule's selector list cut at its top-level commas (a comma inside :is( ) stays). */
function selectors(rule: Rule): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < rule.selector.length; i++) {
    const c = rule.selector[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(rule.selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(rule.selector.slice(start).trim());
  return parts;
}

// Sass writes [data-look="a"] as [data-look=a]
const rootOf = (look: string) => new RegExp(`^html\\[data-look="?${look}"?\\]`);
const tokensOf = (look: string): Record<string, string> => {
  const root = stylesheet.find((r) => r.media === "" && rootOf(look).test(r.selector) && /^html\[data-look="?.+?"?\]$/.test(r.selector));
  expect(root, `no token rule for look ${look}`).toBeDefined();
  return Object.fromEntries([...root!.body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
};

describe("the look cookie", () => {
  it("names three looks", () => {
    expect(LOOK_COOKIE).toBe("look");
    expect([...LOOKS]).toEqual(["a", "b", "c"]);
  });

  it("reads a, b and c", () => {
    expect(parseLook("a")).toBe("a");
    expect(parseLook("b")).toBe("b");
    expect(parseLook("c")).toBe("c");
  });

  it("reads no cookie, an empty one or anything else as no look", () => {
    for (const value of [undefined, null, "", "A", "d", "ab", " a", "a ", "none", "0", "__proto__", "constructor"]) {
      expect(parseLook(value), String(value)).toBeNull();
    }
  });
});

describe("readLook", () => {
  beforeEach(() => {
    cookieJar.value = undefined;
  });

  it("gives the look of the request's cookie", async () => {
    const { readLook } = await import("@/site/look-cookie");
    cookieJar.value = "b";
    expect(await readLook()).toBe("b");
  });

  it("gives null with no cookie and for a value that is not a look", async () => {
    const { readLook } = await import("@/site/look-cookie");
    expect(await readLook()).toBeNull();
    cookieJar.value = "pink";
    expect(await readLook()).toBeNull();
  });
});

describe("the browser bar", () => {
  it("keeps the default's colour with no look", () => {
    expect(viewportFor(null)).toBe(siteViewport);
  });

  it("takes the colour of the look's page and keeps the rest of the viewport", () => {
    for (const look of LOOKS) {
      expect(viewportFor(look).themeColor).toBe(LOOK_THEME_COLOR[look]);
      expect(viewportFor(look).viewportFit).toBe("cover");
      expect(viewportFor(look).interactiveWidget).toBe("resizes-content");
    }
  });

  it("matches the page background each look sets", () => {
    for (const look of LOOKS) expect(LOOK_THEME_COLOR[look]).toBe(tokensOf(look)["--color-bg-primary"]);
  });
});

describe("the looks' stylesheet", () => {
  it("is the last section of the theme, and has rules", () => {
    expect(theme.indexOf("// 17. THE THREE LOOKS")).toBeGreaterThan(theme.indexOf("// 16. FILES ON MESSAGES"));
    expect(stylesheet.length).toBeGreaterThan(100);
  });

  it("is the only part of the theme that names a look", () => {
    expect(theme.slice(0, theme.indexOf("// 17. THE THREE LOOKS"))).not.toContain("data-look");
  });

  it("applies only under a look, so with no cookie nothing changes", () => {
    for (const rule of stylesheet) {
      for (const selector of selectors(rule)) {
        expect(selector, `${selector} is not under a look`).toMatch(/^html\[data-look="?[abc]"?\]/);
      }
    }
  });

  it("gives every look rules of its own", () => {
    for (const look of LOOKS) {
      expect(stylesheet.filter((r) => selectors(r).some((s) => rootOf(look).test(s))).length, look).toBeGreaterThan(40);
    }
  });

  it("never touches the machinery of the phone's panels", () => {
    // The drawer, the swipe row and the full-height chat belong to theme.scss: a look may colour and shape what is inside
    const machinery = /(^|;)\s*(position|overflow(-x|-y)?|scroll-snap-type|scroll-snap-align|scroll-snap-stop|flex-direction|height|min-height|width|inset|transform|visibility|display)\s*:/;
    const panelRoots = /\.(has-panels|panel|panel-drawer|panel-chat|panel-members|panel-scrim|panel-body)(\s|$|,|:|\.)/;
    for (const rule of stylesheet) {
      for (const selector of selectors(rule)) {
        if (!panelRoots.test(selector)) continue;
        // .has-panels may be a descendant (a look styles what is inside the drawer), but the panels themselves stay as they are
        const target = selector.split(/\s+/).pop() ?? "";
        if (/\.(has-panels|panel|panel-drawer|panel-chat|panel-members|panel-scrim|panel-body)$/.test(target)) {
          expect(rule.body, selector).not.toMatch(machinery);
        }
      }
    }
  });

  it("keeps the chat's bar at least as tall as the theme's on a phone", () => {
    const heights = stylesheet.filter((r) => selectors(r).some((s) => /\.has-panels \.chat-channel-bar$/.test(s)) && /min-height/.test(r.body));
    for (const rule of heights) expect(rule.body).toMatch(/min-height:\s*calc\((5[2-9]|[6-9]\d)px \+ env\(safe-area-inset-top, 0px\)\)/);
  });

  it("gates every hover rule behind a pointer that can hover", () => {
    for (const rule of stylesheet) {
      for (const selector of selectors(rule)) {
        // Two exceptions recolour a hover the theme does not gate either, and have to match it or a touch screen keeps the
        // theme's colour after a tap: a field's hover (mustard) and the danger button's (a light red, with the white
        // label of the two light looks on it)
        const recolour = /:hover:not\(:disabled\)$/.test(selector) || /\.btn-danger:hover$/.test(selector);
        if (/:hover/.test(selector) && !recolour) {
          expect(rule.media, selector).toBe("(hover: hover) and (pointer: fine)");
        }
      }
    }
  });

  it("puts no message in a column of its own: an own message stays in the column of the others", () => {
    for (const rule of stylesheet) {
      if (selectors(rule).some((s) => /message-(own|item)/.test(s))) expect(rule.body).not.toMatch(/margin-left:\s*auto/);
    }
  });

  it("uses no transition on every property", () => {
    for (const rule of stylesheet) expect(rule.body).not.toMatch(/transition:\s*all/);
  });
});

describe("what makes the looks different", () => {
  // A look that only recoloured the theme would share its radii, spacing, faces and shapes with it. These are the
  // axes the pitch names: type, colour, density and surfaces.
  const [a, b, c] = LOOKS.map(tokensOf);
  const distinct = (token: string) => new Set([a[token], b[token], c[token]]).size === 3;

  it("gives each look its own colours", () => {
    for (const token of ["--color-bg-primary", "--color-bg-secondary", "--color-text-primary", "--color-accent", "--color-signal", "--color-border"]) {
      expect(distinct(token), token).toBe(true);
    }
  });

  it("gives each look its own type", () => {
    expect(a["--font-sans"]).toContain("--font-look-a-sans");
    expect(b["--font-sans"]).toContain("--font-look-b-sans");
    expect(c["--font-sans"]).toContain("--font-look-c-sans");
    expect(a["--font-display"]).toContain("--font-look-a-serif");
    // a serif for A's headings and messages; the other two have none
    expect(b["--font-display"]).toBeUndefined();
    expect(c["--font-display"]).toBeUndefined();
  });

  it("gives each look its own corners, shadows and spacing", () => {
    for (const token of ["--radius-md", "--radius-xl", "--shadow-md", "--space-md"]) {
      expect(distinct(token), token).toBe(true);
    }
  });

  it("sets one look dark and two light", () => {
    expect([a, b, c].map((t) => t["--color-bg-primary"])).toEqual(["#f8f5ee", "#0e1013", "#eef0fb"]);
  });
});

describe("what each look is readable with", () => {
  // WCAG 2.x contrast: 4.5:1 for text, 3:1 for the outline of a control
  const luminance = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    const [r, g, bl] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const contrast = (x: string, y: string) => {
    const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
    return (hi + 0.05) / (lo + 0.05);
  };

  for (const look of LOOKS) {
    const t = tokensOf(look);
    const token = (name: string) => t[`--color-${name}`];

    it(`look ${look}: text reads on every surface`, () => {
      for (const surface of ["bg-primary", "bg-secondary", "bg-input"]) {
        expect(contrast(token("text-primary"), token(surface)), `primary on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(token("text-secondary"), token(surface)), `secondary on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(token("text-tertiary"), token(surface)), `tertiary on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(token("text-secondary"), token("bg-tertiary")), "secondary on the open row").toBeGreaterThanOrEqual(4.5);
    });

    it(`look ${look}: the accent, the roles and the states read as text`, () => {
      for (const name of ["accent", "signal", "success", "warning", "error"]) {
        for (const surface of ["bg-primary", "bg-secondary"]) {
          expect(contrast(token(name), token(surface)), `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`look ${look}: a button's label reads on its fill`, () => {
      for (const fill of ["accent", "accent-hover", "accent-active", "error"]) {
        expect(contrast(token("accent-ink"), token(fill)), `ink on ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`look ${look}: the outline of a quiet button can be found`, () => {
      expect(contrast(token("edge"), token("bg-primary"))).toBeGreaterThanOrEqual(3);
      expect(contrast(token("edge"), token("bg-secondary"))).toBeGreaterThanOrEqual(3);
    });
  }
});
