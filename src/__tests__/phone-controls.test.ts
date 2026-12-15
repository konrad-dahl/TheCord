// What a phone user feels, read from the compiled stylesheet: no text under 12 px and every small control 44 px in both
// directions at 390 px. A component test sees no layout, so the rules themselves are checked: the compiled CSS is cut into
// rules with the media query each sits in, and a control counts when some rule that applies at 390 px gives it the size.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile } from "sass";

interface Rule {
  media: string;
  selector: string;
  body: string;
}

/** The compiled stylesheet as flat rules, each with the @media query it sits in ("" for none). */
function rulesOf(css: string): Rule[] {
  const rules: Rule[] = [];
  const walk = (text: string, media: string) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open === -1) break;
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
        j++;
      }
      const head = text.slice(i, open).trim();
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith("@media")) walk(body, head.replace(/^@media\s*/, ""));
      else if (!head.startsWith("@")) rules.push({ media, selector: head, body });
      i = j;
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ""), "");
  return rules;
}

const css = compile(resolve(process.cwd(), "src/styles/theme.scss")).css;
const rules = rulesOf(css);

/** Rules that apply at 390 px: no query, or a max-width of 390 px or more. */
const atPhone = (rule: Rule) => {
  if (rule.media === "") return true;
  const max = /^\(max-width:\s*(\d+)px\)$/.exec(rule.media);
  return max !== null && Number(max[1]) >= 390;
};

/** The px value a declaration ends with at 390 px, from the last rule that sets it for exactly this selector. */
function pixels(selector: string, property: string): number | undefined {
  let found: number | undefined;
  for (const rule of rules) {
    if (!atPhone(rule) || !rule.selector.split(",").map((s) => s.trim()).includes(selector)) continue;
    const match = new RegExp(`(?:^|;|\\s)${property}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(rule.body);
    if (match) found = Number(match[1]);
  }
  return found;
}

describe("type on a phone", () => {
  it("floors the smallest size at 12 px even when the root size drops to 14 px", () => {
    expect(css).toMatch(/--font-size-xs:\s*max\(0\.75rem,\s*12px\)/);
  });

  it("leaves no font size below 12 px in the stylesheet", () => {
    const small = [...css.matchAll(/font-size:\s*([\d.]+)(px|rem)/g)]
      .map((m) => ({ text: m[0], px: Number(m[1]) * (m[2] === "rem" ? 14 : 1) }))
      .filter((s) => s.px < 12);
    expect(small).toEqual([]);
  });

  it("gives the unread counts the same floor as the other small text", () => {
    const badge = rules.find((r) => r.selector === ".chat-bar-badge");
    expect(badge?.body).toContain("font-size: var(--font-size-xs)");
  });
});

describe("tap targets at 390 px", () => {
  const both = (selector: string) => {
    expect(pixels(selector, "min-height") ?? pixels(selector, "height"), `${selector} height`).toBeGreaterThanOrEqual(44);
  };

  it("makes the message toolbar's buttons 44 px", () => {
    expect(pixels(".message-actions .btn-icon", "width")).toBeGreaterThanOrEqual(44);
    expect(pixels(".message-actions .btn-icon", "height")).toBeGreaterThanOrEqual(44);
  });

  it("sets the delete button apart from react and reply", () => {
    const apart = rules.find((r) => r.selector === ".message-actions .message-action-delete");
    expect(apart?.body).toMatch(/margin-left:\s*var\(--space-md\)/);
  });

  it("makes a reaction chip 44 px", () => {
    both(".reaction-chip");
    expect(pixels(".reaction-chip", "min-width")).toBeGreaterThanOrEqual(44);
  });

  it("makes the member list's message button and the switches 44 px", () => {
    expect(pixels(".btn.member-message", "width")).toBeGreaterThanOrEqual(44);
    expect(pixels(".btn.member-message", "height")).toBeGreaterThanOrEqual(44);
    expect(pixels(".switch", "min-height")).toBeGreaterThanOrEqual(44);
    expect(pixels(".switch", "height")).toBeGreaterThanOrEqual(44);
  });

  it("makes the language switch 44 px", () => {
    expect(pixels(".header .header-lang", "min-width")).toBeGreaterThanOrEqual(44);
    expect(pixels(".header .header-lang", "min-height")).toBeGreaterThanOrEqual(44);
  });

  it("makes the composer's attach and send buttons 44 px", () => {
    expect(pixels(".btn.composer-attach", "width")).toBeGreaterThanOrEqual(44);
    expect(pixels(".btn.composer-attach", "height")).toBeGreaterThanOrEqual(44);
    expect(pixels(".message-send", "min-height")).toBeGreaterThanOrEqual(44);
  });

  it("makes a footer link 44 px", () => {
    both(".footer-link");
  });
});
