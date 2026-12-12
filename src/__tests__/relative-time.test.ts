// The "last message" time on the servers page: words in the page's language, a date after a week.
import { describe, expect, it } from "vitest";
import { ago } from "@/lib/relative-time";

const now = new Date("2026-12-12T12:00:00Z");
const before = (ms: number) => new Date(now.getTime() - ms);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("ago", () => {
  it("says now for the last moments, in each language", () => {
    expect(ago(before(10 * SECOND), now, "en-GB")).toBe("now");
    expect(ago(before(10 * SECOND), now, "sv-SE")).toBe("nu");
  });
  it("counts minutes, hours and days", () => {
    expect(ago(before(5 * MINUTE), now, "en-GB")).toMatch(/^5 min/);
    expect(ago(before(3 * HOUR), now, "en-GB")).toMatch(/^3 hr/);
    expect(ago(before(1 * DAY), now, "en-GB")).toBe("yesterday");
    expect(ago(before(1 * DAY), now, "sv-SE")).toBe("i går");
    expect(ago(before(3 * DAY), now, "en-GB")).toMatch(/^3 days/);
  });
  it("writes a date after a week", () => {
    expect(ago(new Date("2026-11-20T09:00:00Z"), now, "en-GB")).toBe("20 Nov");
    expect(ago(new Date("2026-11-20T09:00:00Z"), now, "sv-SE")).toMatch(/^20 nov/);
  });
  it("treats a time ahead of the server's clock as now", () => {
    expect(ago(new Date(now.getTime() + 2 * MINUTE), now, "en-GB")).toBe("now");
  });
});
