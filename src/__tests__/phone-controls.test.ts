// What a phone user feels, read from the compiled stylesheet: no text under 12 px and every small control 44 px in both
// directions at 390 px. A component test sees no layout, so the rules themselves are checked: the compiled CSS is cut into
// rules with the media query each sits in, and a control counts when some rule that applies at 390 px gives it the size.
import { describe, expect, it } from "vitest";
import { bodyOf, css, pixels, rules } from "./compiled-css";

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

  // The last value a property is given is the one that holds: the phone's rule has to come after the one that hangs the
  // toolbar over the row's edge
  const last = (selector: string, property: string) =>
    [...bodyOf(selector).matchAll(new RegExp(`(?:^|;|\\s)${property}:\\s*([^;]+)`, "g"))].pop()?.[1].trim();

  it("stands the message toolbar over the row, clear of its text, or under it", () => {
    expect(last(".message-actions", "top")).toBe("auto");
    expect(last(".message-actions", "bottom")).toBe("100%");
    expect(last(".message-actions.is-below", "top")).toBe("100%");
    expect(last(".message-actions.is-below", "bottom")).toBe("auto");
  });

  it("sets the delete button apart from react and reply", () => {
    const apart = rules.find((r) => r.selector === ".message-actions .message-action-delete");
    expect(apart?.body).toMatch(/margin-left:\s*var\(--space-md\)/);
  });

  it("makes a reaction chip 44 px", () => {
    both(".reaction-chip");
    expect(pixels(".reaction-chip", "min-width")).toBeGreaterThanOrEqual(44);
  });

  it("makes the member list's message button, its actions button and the switches 44 px", () => {
    expect(pixels(".btn.member-message", "width")).toBeGreaterThanOrEqual(44);
    expect(pixels(".btn.member-message", "height")).toBeGreaterThanOrEqual(44);
    expect(pixels(".btn.member-chevron", "width")).toBeGreaterThanOrEqual(44);
    expect(pixels(".btn.member-chevron", "height")).toBeGreaterThanOrEqual(44);
    expect(pixels(".switch", "min-height")).toBeGreaterThanOrEqual(44);
    expect(pixels(".switch", "height")).toBeGreaterThanOrEqual(44);
  });

  it("keeps a switch from shrinking below its 44 px track in a flex row beside a long label", () => {
    expect(bodyOf(".switch")).toMatch(/flex-shrink:\s*0/);
  });

  it("makes a person's row in a private channel's list 44 px and leaves the box in it square", () => {
    const row = rules.find((r) => r.selector === ".channel-person" && r.media === "(pointer: coarse)");
    expect(row?.body).toMatch(/min-height:\s*44px/);
    const box = rules.find((r) => r.selector === ".has-panels .panel-drawer .channel-person input[type=checkbox]");
    expect(box?.body).toMatch(/min-height:\s*0/);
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
