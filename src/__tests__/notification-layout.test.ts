// What the notification choices look like at 390 px and 1440 px, read from the compiled stylesheet (no browser draws in
// these tests): a thumb-sized button, a menu that cannot be wider than the screen, and long names that wrap.
import { describe, expect, it } from "vitest";
import { bodyOf, pixels, rules } from "./compiled-css";

describe("the notification choices", () => {
  it("are 44 px tall, so a thumb hits them, and fill the width of their menu or section", () => {
    expect(pixels(".notify-choice", "min-height")).toBeGreaterThanOrEqual(44);
    expect(bodyOf(".notify-choice")).toContain("width: 100%");
  });

  it("let the hint and the label wrap rather than push the layout wider", () => {
    expect(bodyOf(".notify-choice-text")).toContain("min-width: 0");
    expect(bodyOf(".notify-choice-label")).toContain("overflow-wrap: anywhere");
    expect(bodyOf(".notify-choice-hint")).toContain("overflow-wrap: anywhere");
    expect(bodyOf(".notification-server-name")).toContain("overflow-wrap: anywhere");
  });

  it("open in a channel menu that is never wider than the screen, on a phone or on a desktop", () => {
    const menu = rules.find((r) => r.selector === ".channel-menu.is-notify");
    expect(menu?.body).toMatch(/width:\s*min\(20rem,\s*100vw/);
  });

  it("give a muted channel's name the quiet colour", () => {
    expect(rules.some((r) => r.selector === ".channel-item.is-muted .channel-name")).toBe(true);
  });
});
