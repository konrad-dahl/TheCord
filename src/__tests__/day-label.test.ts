import { describe, expect, it } from "vitest";
import { dayLabel, isNewDay } from "@/lib/day-label";

const words = { today: "Today", yesterday: "Yesterday" };
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
const now = new Date(2027, 0, 1, 9);

describe("the day between messages", () => {
  it("is called what a person calls it", () => {
    expect(dayLabel(at(2027, 1, 1, 0), now, "en-GB", words)).toBe("Today");
    expect(dayLabel(at(2026, 12, 31, 23), now, "en-GB", words)).toBe("Yesterday");
    expect(dayLabel(at(2026, 12, 30), now, "en-GB", words)).toMatch(/^Wednesday,? 30 December 2026$/);
    expect(dayLabel(at(2027, 1, 1), new Date(2027, 0, 9), "sv-SE", words)).toBe("Fredag 1 januari");
  });

  it("starts at midnight where the reader is, and at the first message", () => {
    expect(isNewDay(undefined, at(2027, 1, 1))).toBe(true);
    expect(isNewDay(at(2026, 12, 31, 23), at(2027, 1, 1, 0))).toBe(true);
    expect(isNewDay(at(2027, 1, 1, 0), at(2027, 1, 1, 23))).toBe(false);
  });
});
