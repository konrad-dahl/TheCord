import { describe, expect, it } from "vitest";
import { isEmojiOnly } from "@/lib/emoji-only";

describe("a message of emoji alone", () => {
  it("is one, two or three of them, whatever each is made of", () => {
    for (const text of ["\u{1F600}", " \u{1F600}\u{1F389} ", "\u{1F44D}\u{1F3FD}", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}", "\u{1F1F8}\u{1F1EA}", "\u2764\uFE0F \u{1F389} \u{1F600}"]) {
      expect(isEmojiOnly(text), text).toBe(true);
    }
  });

  it("is not a text, a number, a sign, nothing at all or a long row", () => {
    for (const text of ["", "  ", "ok \u{1F600}", "1", "12#", "\u00A9", "\u2122", ":-)", "\u{1F600}\u{1F600}\u{1F600}\u{1F600}", "\u{1F600}".repeat(500)]) {
      expect(isEmojiOnly(text), text).toBe(false);
    }
  });
});
