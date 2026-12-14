// What the server accepts as a reaction, and what the picker offers. The check is the server's: the picker's list is
// only a convenience, so every entry of it has to pass the same check.
import { describe, expect, it } from "vitest";
import { MAX_REACTIONS_PER_MESSAGE, isSingleEmoji, normalizeEmoji } from "@/lib/emoji";
import { COMMON_EMOJI, EMOJI_ENTRIES, EMOJI_GROUPS, searchEmoji } from "@/lib/emoji-data";

describe("one Unicode emoji", () => {
  it.each([
    ["a pictograph", "👍"],
    ["a pictograph with the emoji variation selector", "❤️"],
    ["a skin tone", "👍🏽"],
    ["a zero-width-joiner sequence", "👩‍💻"],
    ["a longer joined sequence (a family)", "👨‍👩‍👧‍👦"],
    ["a joined sequence with a variation selector (a flag)", "🏳️‍🌈"],
    ["a country flag from two regional indicators", "🇸🇪"],
    ["a flag from a tag sequence", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"],
    ["a keycap", "1️⃣"],
  ])("accepts %s", (_what, value) => {
    expect(isSingleEmoji(value)).toBe(true);
    expect(normalizeEmoji(value)).not.toBeNull();
  });

  it.each([
    ["a word", "hello"],
    ["a letter", "a"],
    ["a digit", "1"],
    ["two emoji", "👍👍"],
    ["two different emoji", "👍❤️"],
    ["an emoji and a letter", "👍a"],
    ["an emoji with a space around it", " 👍 "],
    ["an HTML string", "<b>x</b>"],
    ["an HTML string with an image and a handler", "<img src=x onerror=alert(1)>"],
    ["a script tag", "<script>alert(1)</script>"],
    ["an empty string", ""],
    ["a lone joiner", "‍"],
    ["an emoji ending on a joiner", "👍‍"],
    ["half a flag", "🇸"],
    ["a mention token", "<@user-1>"],
    ["a very long string of one emoji repeated", "👍".repeat(40)],
  ])("refuses %s", (_what, value) => {
    expect(isSingleEmoji(value)).toBe(false);
    expect(normalizeEmoji(value)).toBeNull();
  });

  it("refuses what is not a string", () => {
    for (const value of [undefined, null, 5, {}, ["👍"]]) expect(normalizeEmoji(value)).toBeNull();
  });

  it("stores a character that is text by default with its variation selector, so one emoji is one reaction", () => {
    expect(normalizeEmoji("❤")).toBe("❤️");
    expect(normalizeEmoji("❤️")).toBe("❤️");
    expect(normalizeEmoji("👍")).toBe("👍");
  });

  it("allows at most twenty different emoji on a message", () => {
    expect(MAX_REACTIONS_PER_MESSAGE).toBe(20);
  });
});

describe("the picker's list", () => {
  it("holds only emoji the server accepts, each already in its stored form", () => {
    for (const { emoji } of EMOJI_ENTRIES) {
      expect(isSingleEmoji(emoji), emoji).toBe(true);
      expect(normalizeEmoji(emoji), emoji).toBe(emoji);
    }
    for (const emoji of COMMON_EMOJI) expect(normalizeEmoji(emoji), emoji).toBe(emoji);
  });

  it("has no emoji twice and every group filled", () => {
    const all = EMOJI_ENTRIES.map((e) => e.emoji);
    expect(new Set(all).size).toBe(all.length);
    for (const group of EMOJI_GROUPS) expect(EMOJI_ENTRIES.some((e) => e.group === group), group).toBe(true);
  });

  it("has English and Swedish words for every emoji", () => {
    for (const entry of EMOJI_ENTRIES) expect(entry.words.trim().split(/\s+/).length, entry.emoji).toBeGreaterThanOrEqual(2);
  });

  it("searches by English word, by Swedish word, by the start of a word and by the emoji itself", () => {
    expect(searchEmoji("heart").map((e) => e.emoji)).toContain("❤️");
    expect(searchEmoji("hjärta").map((e) => e.emoji)).toContain("❤️");
    expect(searchEmoji("hj").map((e) => e.emoji)).toContain("💔");
    expect(searchEmoji("katt").map((e) => e.emoji)).toEqual(["🐱"]);
    expect(searchEmoji("🔥").map((e) => e.emoji)).toContain("🔥");
    expect(searchEmoji("  FIRE ").map((e) => e.emoji)).toContain("🔥");
  });

  it("needs every word typed to match, finds nothing for nonsense and everything for an empty search", () => {
    expect(searchEmoji("red heart").map((e) => e.emoji)).toContain("❤️");
    expect(searchEmoji("red cat")).toEqual([]);
    expect(searchEmoji("zzzzqq")).toEqual([]);
    expect(searchEmoji("")).toHaveLength(EMOJI_ENTRIES.length);
  });
});
