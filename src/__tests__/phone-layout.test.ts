// What the phone layout asks of the browser and of the stylesheet, which no component test sees: the page runs under the
// status bar (viewport-fit=cover) and the chat's bar starts below it, and every tap target in the drawer is 44 px tall.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { siteViewport } from "@/site/viewport";

const scss = readFileSync(resolve(process.cwd(), "src/styles/theme.scss"), "utf8");

/** The body of the first rule that starts with `selector`, up to its matching brace. */
function rule(selector: string): string {
  const start = scss.indexOf(selector);
  expect(start, `no rule for ${selector}`).toBeGreaterThan(-1);
  const open = scss.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < scss.length; i++) {
    if (scss[i] === "{") depth++;
    if (scss[i] === "}" && --depth === 0) return scss.slice(open + 1, i);
  }
  throw new Error(`unclosed rule for ${selector}`);
}

describe("the viewport", () => {
  it("covers the whole screen and lets the keyboard shrink the page", () => {
    expect(siteViewport.viewportFit).toBe("cover");
    expect(siteViewport.interactiveWidget).toBe("resizes-content");
  });
});

describe("the phone's stylesheet", () => {
  it("starts the chat's bar below the status bar", () => {
    const bar = rule("  .has-panels .chat-channel-bar {");
    expect(bar).toContain("env(safe-area-inset-top");
    expect(bar).toMatch(/min-height: calc\(52px \+ env\(safe-area-inset-top/);
  });

  it("starts the site header below the status bar too", () => {
    expect(rule(".header {")).toContain("padding-top: env(safe-area-inset-top");
  });

  it("makes every tap target in the drawer at least 44 px tall", () => {
    const targets = rule('  .has-panels .panel-drawer {');
    expect(targets).toMatch(/:is\(a, button, input, select, \[role="menuitem"\]\)\s*\{\s*min-height: 44px;/);
    expect(targets).toMatch(/\.btn-icon\s*\{\s*min-width: 44px;/);
  });

  it("lets the chat fill its panel, whatever the messages in it are", () => {
    const chat = rule("  .has-panels .chat-main-area {");
    expect(chat).toMatch(/flex: 1;/);
    expect(chat).toMatch(/min-width: 0;/);
  });

  it("sizes the page to the visual viewport while the keyboard is up", () => {
    const page = rule("  .layout-body:has(.has-panels) {");
    expect(page).toContain("var(--vv-height, 100dvh)");
    expect(page).toContain("var(--vv-top, 0px)");
  });
});
