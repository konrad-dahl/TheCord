// The rules of moderation that need no database: the ladder, the length of a time-out, when it is over, the reason, the
// schemas the routes validate with, and the words the dictionary gives a length of time in each language.
import { describe, expect, it } from "vitest";
import { MemberRole } from "@prisma/client";
import {
  cleanReason,
  outranks,
  REASON_MAX,
  roleCanModerate,
  TIMEOUT_MAX_SECONDS,
  TIMEOUT_MIN_SECONDS,
  TIMEOUT_PRESET_SECONDS,
  timeoutActive,
} from "@/lib/moderation";
import { banMemberSchema, optionalReasonSchema, removeMessageSchema, timeoutMemberSchema } from "@/lib/validations/moderation";
import { dictionary, durationUnit, translateError } from "@/i18n/dictionary";

const { OWNER, MODERATOR, GUEST } = MemberRole;

describe("the ladder", () => {
  it("puts the owner over the moderators, and the moderators over the guests", () => {
    expect(outranks(OWNER, MODERATOR)).toBe(true);
    expect(outranks(OWNER, GUEST)).toBe(true);
    expect(outranks(MODERATOR, GUEST)).toBe(true);
  });

  it("lets nobody act on an equal role", () => {
    for (const role of [OWNER, MODERATOR, GUEST]) expect(outranks(role, role)).toBe(false);
  });

  it("lets nobody act on a higher role", () => {
    expect(outranks(MODERATOR, OWNER)).toBe(false);
    expect(outranks(GUEST, OWNER)).toBe(false);
    expect(outranks(GUEST, MODERATOR)).toBe(false);
  });

  it("is the same rule for every action: the owner and the moderators moderate, a guest does not", () => {
    expect(roleCanModerate(OWNER)).toBe(true);
    expect(roleCanModerate(MODERATOR)).toBe(true);
    expect(roleCanModerate(GUEST)).toBe(false);
  });
});

describe("when a time-out is over", () => {
  const until = new Date("2026-12-14T12:00:00.000Z");

  it("holds until its time", () => {
    expect(timeoutActive(until, new Date("2026-12-14T11:59:59.999Z"))).toBe(true);
  });

  it("is over at the moment it ends, and after", () => {
    expect(timeoutActive(until, until)).toBe(false);
    expect(timeoutActive(until, new Date("2026-12-14T12:00:00.001Z"))).toBe(false);
    expect(timeoutActive(until, new Date("2027-01-01T00:00:00.000Z"))).toBe(false);
  });

  it("reads the clock when no time is given", () => {
    expect(timeoutActive(new Date(Date.now() + 60_000))).toBe(true);
    expect(timeoutActive(new Date(Date.now() - 60_000))).toBe(false);
  });
});

describe("the reason", () => {
  it("is trimmed, and nothing is a null", () => {
    expect(cleanReason("  Spam  ")).toBe("Spam");
    expect(cleanReason("   ")).toBeNull();
    expect(cleanReason("")).toBeNull();
    expect(cleanReason(undefined)).toBeNull();
    expect(cleanReason(null)).toBeNull();
  });

  it("is required for a ban, a time-out and a removed message, up to 300 characters", () => {
    for (const schema of [banMemberSchema, removeMessageSchema]) {
      expect(schema.safeParse({ reason: "Spam" }).success).toBe(true);
      expect(schema.safeParse({ reason: "x".repeat(REASON_MAX) }).success).toBe(true);
      expect(schema.safeParse({ reason: "x".repeat(REASON_MAX + 1) }).success).toBe(false);
      expect(schema.safeParse({ reason: "   " }).success).toBe(false);
      expect(schema.safeParse({}).success).toBe(false);
    }
    expect(REASON_MAX).toBe(300);
  });

  it("is optional for a kick, an unban and a lifted time-out", () => {
    expect(optionalReasonSchema.safeParse({}).success).toBe(true);
    expect(optionalReasonSchema.safeParse({ reason: null }).success).toBe(true);
    expect(optionalReasonSchema.safeParse({ reason: "Because" }).success).toBe(true);
    expect(optionalReasonSchema.safeParse({ reason: "x".repeat(REASON_MAX + 1) }).success).toBe(false);
  });
});

describe("the length of a time-out", () => {
  it("runs from a minute to a week", () => {
    expect(TIMEOUT_MIN_SECONDS).toBe(60);
    expect(TIMEOUT_MAX_SECONDS).toBe(7 * 24 * 3600);
    expect(timeoutMemberSchema.safeParse({ durationSeconds: 60, reason: "r" }).success).toBe(true);
    expect(timeoutMemberSchema.safeParse({ durationSeconds: 604800, reason: "r" }).success).toBe(true);
    expect(timeoutMemberSchema.safeParse({ durationSeconds: 59, reason: "r" }).success).toBe(false);
    expect(timeoutMemberSchema.safeParse({ durationSeconds: 604801, reason: "r" }).success).toBe(false);
  });

  it("keeps its end where a browser timer can reach it", () => {
    expect(TIMEOUT_MAX_SECONDS * 1000).toBeLessThan(2 ** 31 - 1);
  });

  it("offers lengths that are all allowed", () => {
    for (const seconds of TIMEOUT_PRESET_SECONDS) {
      expect(timeoutMemberSchema.safeParse({ durationSeconds: seconds, reason: "r" }).success).toBe(true);
    }
  });

  it("is named in the biggest whole unit", () => {
    expect(durationUnit(60)).toEqual({ n: 1, unit: "minute" });
    expect(durationUnit(300)).toEqual({ n: 5, unit: "minute" });
    expect(durationUnit(3600)).toEqual({ n: 1, unit: "hour" });
    expect(durationUnit(86400)).toEqual({ n: 1, unit: "day" });
    expect(durationUnit(604800)).toEqual({ n: 1, unit: "week" });
    expect(durationUnit(7200)).toEqual({ n: 2, unit: "hour" });
    expect(durationUnit(90)).toEqual({ n: 2, unit: "minute" });
  });

  it("is spoken in each language, with the plural where it belongs", () => {
    const en = dictionary.en.moderation.duration;
    const sv = dictionary.sv.moderation.duration;
    expect([60, 300, 3600, 86400, 604800, 172800].map(en)).toEqual(["1 minute", "5 minutes", "1 hour", "1 day", "1 week", "2 days"]);
    expect([60, 300, 3600, 86400, 604800, 172800].map(sv)).toEqual(["1 minut", "5 minuter", "1 timme", "1 dag", "1 vecka", "2 dagar"]);
  });
});

describe("what the routes answer, in Swedish", () => {
  it.each([
    "Forbidden: You do not have permission to ban this member",
    "Forbidden: You do not have permission to time out this member",
    "Forbidden: You do not have permission to lift this timeout",
    "Forbidden: You do not have permission to lift this ban",
    "A reason is required",
    "A reason must be 300 characters or less",
    "A timeout lasts at least one minute",
    "A timeout lasts at most one week",
    "The length of a timeout must be a whole number of seconds",
    "This member is not timed out",
    "Ban not found",
    "Failed to ban member",
    "Failed to time out member",
    "Failed to lift the time-out",
    "timed_out",
  ])("has %s", (message) => {
    expect(translateError("sv", message)).not.toBe(message);
    expect(translateError("en", message)).toBe(message);
  });
});
