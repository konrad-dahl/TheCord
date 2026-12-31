// What the picker offers. The devices check a reaction that arrives (dm-protocol.ts), so every entry of the picker has to pass that check.
import { describe, expect, it } from "vitest";
import { COMMON_EMOJI, EMOJI_ENTRIES, EMOJI_GROUPS, searchEmoji } from "@/lib/emoji-data";
import { emoji as accepted } from "@/lib/e2ee/dm-protocol";

describe("the picker's list", () => {
  it("holds only emoji the devices accept, each as it is stored", () => {
    for (const value of [...EMOJI_ENTRIES.map((entry) => entry.emoji), ...COMMON_EMOJI]) expect(accepted(value), value).toBe(value);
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
