// The colours of people and servers and the two themes, read from the compiled stylesheet: every text on every ground it stands on.
import { describe, expect, it } from "vitest";
import { css, rules } from "./compiled-css";
import { TINTS, tintOf } from "@/lib/tint";
import { GROUND, themeOf } from "@/site/theme";

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const linear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => channels(hex).reduce((sum, c, i) => sum + linear(c) * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
const mix = (a: string, b: string, share: number) => "#" + channels(a).map((c, i) => Math.round(c * share + channels(b)[i] * (1 - share)).toString(16).padStart(2, "0")).join("");

/** A token's value in each theme: the light one is written first. */
const token = (name: string) => [...css.matchAll(new RegExp(`${name}:\\s*([^;]+);`, "g"))].slice(0, 2).map((m) => m[1]);
const fills = Array.from({ length: TINTS }, (_, i) => new RegExp(`\\.tint-${i} \\{\\s*--tint:\\s*(#[0-9a-f]{6})`).exec(css)![1]);
const INK = /--color-accent-ink:\s*(#[0-9a-f]{6})/.exec(css)![1];
const grounds = ["--color-bg-primary", "--color-bg-secondary", "--color-bg-tertiary"];

describe("the colour of a person or a server", () => {
  it("comes from the id alone: the same every time, and one of the classes the stylesheet has", () => {
    const ids = Array.from({ length: 2000 }, () => crypto.randomUUID());
    for (const id of ids) {
      expect(tintOf(id)).toBe(tintOf(id));
      expect(css).toContain(`.${tintOf(id)} {`);
    }
    // Every colour is used, and none is anybody's three times out of ten
    const used = new Map<string, number>();
    for (const id of ids) used.set(tintOf(id), (used.get(tintOf(id)) ?? 0) + 1);
    expect(used.size).toBe(TINTS);
    expect(Math.max(...used.values())).toBeLessThan(ids.length * 0.15);
    // Pinned: a change here changes the colour of everybody
    expect(tintOf("00000000-0000-4000-8000-0000000000a2")).toBe("tint-0");
  });

  it("tells any two of the colours apart", () => {
    for (const a of fills) for (const b of fills) if (a !== b) expect(Math.hypot(...channels(a).map((c, i) => c - channels(b)[i])), `${a} ${b}`).toBeGreaterThan(38);
  });

  it("has ink that reads on every fill, and a name that reads on every ground and in every bubble, in both themes", () => {
    for (const fill of fills) expect(contrast(fill, INK), fill).toBeGreaterThanOrEqual(4.5);
    for (const theme of [0, 1]) {
      const sheet = token("--color-bg-secondary")[theme];
      const share = parseFloat(token("--tint-share")[theme]) / 100;
      for (let i = 0; i < TINTS; i++) {
        const text = token(`--tint-text-${i}`)[theme];
        for (const ground of grounds) expect(contrast(text, token(ground)[theme]), `${text} ${ground}`).toBeGreaterThanOrEqual(4.5);
        // The bubble under the pointer holds seven points more of the colour
        const bubble = mix(fills[i], sheet, share + 0.07);
        for (const words of ["--color-text-primary", "--color-text-secondary"]) expect(contrast(token(words)[theme], bubble), `${words} ${fills[i]}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("the two themes", () => {
  it("hold the same names", () => {
    const [light, dark] = [...css.matchAll(/color-scheme:\s*(?:light|dark);([^}]*)/g)].slice(0, 2).map((m) => [...m[1].matchAll(/(--(?:color|tint|shadow)[\w-]*):/g)].map((n) => n[1]));
    for (const name of dark) expect(light, name).toContain(name);
  });

  it("keep every text at 4.5:1 or more on every ground, and a line that has to be seen at 3:1", () => {
    for (const theme of [0, 1]) {
      for (const ground of grounds.map((name) => token(name)[theme])) {
        for (const text of ["--color-text-primary", "--color-text-secondary", "--color-text-tertiary", "--color-accent-text", "--color-signal", "--color-error"]) {
          expect(contrast(token(text)[theme], ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
        for (const line of ["--color-edge", "--color-border-focus"]) expect(contrast(token(line)[theme], ground), `${line} on ${ground}`).toBeGreaterThanOrEqual(3);
      }
      expect(contrast(token("--color-danger-ink")[theme], token("--color-error")[theme])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("give the browser's bar the ground of the page", () => {
    expect([GROUND.light, GROUND.dark]).toEqual(token("--color-bg-primary"));
  });

  it("take the choice from the cookie and from nothing else that looks like it", () => {
    expect(themeOf("a=1; theme=dark; b=2")).toBe("dark");
    expect(themeOf("theme=light")).toBe("light");
    for (const other of [null, "", "theme=blue", "mytheme=dark", "theme=darker", 'theme="><script>']) expect(themeOf(other)).toBeNull();
  });
});

describe("the typewriter face", () => {
  it("is for code, keys and digits that are compared sign by sign, and no label is set in capitals", () => {
    const users = rules.filter((r) => /font-family:\s*var\(--font-mono\)/.test(r.body)).flatMap((r) => r.selector.split(",").map((s) => s.trim()));
    expect(users.length).toBeGreaterThan(5);
    for (const selector of users) expect(selector).toMatch(/code|backup/);
    expect(css).not.toMatch(/text-transform:\s*uppercase/);
  });
});
