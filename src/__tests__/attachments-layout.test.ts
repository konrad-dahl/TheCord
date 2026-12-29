// What the files ask of the stylesheet on a phone at 390 px, which no component test sees: the attach button is a target
// a thumb finds, a picture holds its place before it loads, the viewer fills the screen under the status bar and over the
// panels, and a swipe on it is the page's own to read.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const scss = readFileSync(resolve(process.cwd(), "src/styles/theme.scss"), "utf8");

/** The body of the first rule that starts with `selector`, up to its matching brace. */
function rule(selector: string): string {
  const start = scss.indexOf(`\n${selector} {`);
  expect(start, `no rule for ${selector}`).toBeGreaterThan(-1);
  const open = scss.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < scss.length; i++) {
    if (scss[i] === "{") depth++;
    if (scss[i] === "}" && --depth === 0) return scss.slice(open + 1, i);
  }
  throw new Error(`unclosed rule for ${selector}`);
}

/** A length in the sheet as pixels, for the units it uses here. */
function px(value: string): number {
  const match = value.match(/^([\d.]+)(px|rem)$/);
  expect(match, value).not.toBeNull();
  return match![2] === "rem" ? Number(match![1]) * 16 : Number(match![1]);
}
const declared = (body: string, property: string) => body.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`))?.[1].trim() ?? "";

describe("the composer on a phone", () => {
  it("has an attach button of at least 44 px in each direction, beside the box and not behind it", () => {
    const button = rule(".btn.composer-attach");
    expect(px(declared(button, "width"))).toBeGreaterThanOrEqual(44);
    expect(px(declared(button, "height"))).toBeGreaterThanOrEqual(44);
    expect(declared(button, "flex")).toBe("none");
    expect(declared(button, "touch-action")).toBe("manipulation");
  });

  it("has a remove button on each file that is pressed at 44 px: its hit area reaches outside the icon", () => {
    const remove = rule(".btn.composer-file-remove");
    // The button is the size of every icon button (32 px); the pseudo-element adds 6 px on each side: 44 px
    expect(remove).toMatch(/&::before\s*\{[^}]*inset:\s*-6px/);
  });

  it("keeps the files in one row that scrolls sideways, so five files do not push the box off the screen", () => {
    const list = rule(".composer-files");
    expect(declared(list, "display")).toBe("flex");
    expect(declared(list, "overflow-x")).toBe("auto");
  });

  it("shows why a file was refused in whole: the text wraps, and its chip takes a row of its own if need be", () => {
    const state = rule(".composer-file-state");
    const refused = state.match(/\.composer-file\.is-error &\s*\{([^}]*)\}/)![1];
    expect(declared(refused, "white-space")).toBe("normal");
    expect(declared(refused, "overflow")).toBe("visible");
    expect(declared(refused, "overflow-wrap")).toBe("anywhere");
    expect(declared(rule(".composer-files:has(.composer-file.is-error)"), "flex-wrap")).toBe("wrap");
    expect(declared(rule(".composer-file.is-error"), "max-width")).toBe("100%");
  });

  it("never shows the real file input", () => {
    expect(declared(rule(".composer-file-input"), "display")).toBe("none");
  });
});

describe("the files in a message", () => {
  it("gives a picture a frame of fixed size before it has loaded, so the list does not jump", () => {
    const frame = rule("button.attachment-thumb");
    expect(px(declared(frame, "height"))).toBeGreaterThan(0);
    expect(declared(frame, "width")).toBe("100%");
    expect(declared(frame, "overflow")).toBe("hidden");
    // A grid of pictures is square cells, which also hold their size
    expect(frame).toMatch(/\.attachment-images\.is-grid &\s*\{[^}]*aspect-ratio:\s*1/);
  });

  it("never lets the pictures be wider than the room: 320 px, and less on a narrow phone", () => {
    const images = rule(".attachment-images");
    expect(px(declared(images, "width"))).toBeLessThanOrEqual(390);
    expect(declared(images, "max-width")).toBe("100%");
    const file = rule("a.attachment-file");
    expect(declared(file, "max-width")).toBe("100%");
    expect(px(declared(file, "min-height"))).toBeGreaterThanOrEqual(44);
  });

  it("shows only the end of a long name when it must cut: the start gets the ellipsis", () => {
    expect(declared(rule(".file-name-start"), "text-overflow")).toBe("ellipsis");
    expect(declared(rule(".file-name-end"), "flex")).toBe("none");
  });

  it("changes hover only for a pointer that can hover, so a tap does not leave a thumbnail stuck in its hover look", () => {
    for (const selector of ["button.attachment-thumb", "a.attachment-file", ".viewer-button"]) {
      const body = rule(selector);
      expect(body, selector).toMatch(/@media \(hover: hover\) and \(pointer: fine\)\s*\{\s*&:hover/);
    }
  });
});

describe("the viewer", () => {
  it("fills the screen above the header, the panels and the search", () => {
    const viewer = rule(".viewer");
    expect(declared(viewer, "position")).toBe("fixed");
    expect(declared(viewer, "inset")).toBe("0");
    expect(Number(declared(viewer, "z-index"))).toBeGreaterThan(140);
  });

  it("keeps its bar and the picture out of the status bar, the home indicator and the notch", () => {
    expect(rule(".viewer")).toContain("env(safe-area-inset-top");
    const stage = rule(".viewer-stage");
    for (const edge of ["right", "bottom", "left"]) expect(stage).toContain(`env(safe-area-inset-${edge}`);
    expect(rule(".viewer-bar")).toContain("env(safe-area-inset-top");
  });

  it("has buttons of 44 px", () => {
    const button = rule(".viewer-button");
    expect(px(declared(button, "width"))).toBeGreaterThanOrEqual(44);
    expect(px(declared(button, "height"))).toBeGreaterThanOrEqual(44);
  });

  it("reads a swipe up and down itself and leaves the pinch to the browser, so the page behind it does not scroll", () => {
    const stage = rule(".viewer-stage");
    expect(declared(stage, "touch-action")).toBe("pinch-zoom");
    expect(declared(stage, "overscroll-behavior")).toBe("contain");
  });

  it("sizes the picture to the visible screen (dynamic viewport height), not to the tallest it can be", () => {
    expect(rule(".viewer-figure")).toMatch(/max-height:\s*calc\(100dvh/);
  });

  it("animates only opacity and transform, with a custom ease-out, and never from scale(0)", () => {
    const figure = rule(".viewer-figure");
    expect(declared(figure, "transition")).toMatch(/^opacity 180ms var\(--ease-out\), transform 220ms var\(--ease-out\)$/);
    expect(scss).toMatch(/@starting-style\s*\{[^@]*\.viewer-figure\s*\{[^}]*scale\(0\.96\)/);
    expect(scss).not.toMatch(/\.viewer[^{]*\{[^}]*scale\(0\)/);
    expect(scss).not.toMatch(/\.viewer[^{]*\{[^}]*transition:\s*all/);
  });

  it("lets a tap beside the title and the buttons reach the backdrop, and only the buttons take taps", () => {
    const bar = rule(".viewer-bar");
    expect(declared(bar, "pointer-events")).toBe("none");
    expect(bar).toMatch(/>\s*\*\s*\{\s*pointer-events:\s*auto/);
  });
});
