// The visible part of the screen while the on-screen keyboard is up (iOS Safari does not shrink the page for it).
import { describe, expect, it } from "vitest";
import { viewportBox } from "@/lib/visual-viewport";

describe("viewportBox", () => {
  it("is the whole screen with no keyboard", () => {
    expect(viewportBox({ height: 844, offsetTop: 0 }, 844)).toEqual({ height: 844, top: 0, keyboard: false });
  });

  it("is the part above the keyboard, and says a keyboard is up", () => {
    expect(viewportBox({ height: 510, offsetTop: 0 }, 844)).toEqual({ height: 510, top: 0, keyboard: true });
  });

  it("keeps where the visible part starts when iOS has scrolled the page up to the field", () => {
    expect(viewportBox({ height: 510, offsetTop: 120.4 }, 844)).toEqual({ height: 510, top: 120, keyboard: true });
  });

  it("does not take the browser's bar growing and shrinking for a keyboard, nor a bounce for a negative top", () => {
    expect(viewportBox({ height: 790, offsetTop: -12 }, 844)).toEqual({ height: 790, top: 0, keyboard: false });
  });

  it("rounds a fractional height", () => {
    expect(viewportBox({ height: 509.6, offsetTop: 0 }, 844).height).toBe(510);
  });
});
