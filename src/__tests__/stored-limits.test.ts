// @vitest-environment node
// The counter of the limits that are kept in the database: calls in a fixed window, the time until the next window, each
// person and each kind of action apart, and the count surviving a restart of the process (a fresh import of the module over
// the same rows), which the in-memory limits of limits.ts do not.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AVATAR_RATE, CONVERSATION_RATE, EXPORT_RATE, JOIN_RATE, TOO_MANY_TIMES } from "@/lib/limits";

const { counters } = await vi.hoisted(async () => {
  const { createRateCounters } = await import("./fake-rate-counters");
  return { counters: createRateCounters() };
});

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fake-rate-counters")).withRateCounters({}, counters) }));
vi.mock("@/lib/stored-limits", async (importOriginal) => importOriginal());

import { takeStoredRate, storedRateRefusal } from "@/lib/stored-limits";

const rule = { max: 3, windowMs: 60_000 };
const T0 = 1_800_000_000_000;

beforeEach(() => {
  counters.rows.length = 0;
  vi.clearAllMocks();
});

describe("takeStoredRate", () => {
  it("lets max calls through in a window and refuses the next, with the time left of the window", async () => {
    for (let i = 0; i < 3; i++) expect(await takeStoredRate("export", "alice", rule, T0 + i * 1000)).toEqual({ ok: true });
    expect(await takeStoredRate("export", "alice", rule, T0 + 10_000)).toEqual({ ok: false, retryAfterMs: 50_000 });
  });

  it("opens a new window when the old one has ended, and counts from one again", async () => {
    for (let i = 0; i < 4; i++) await takeStoredRate("export", "alice", rule, T0);
    expect((await takeStoredRate("export", "alice", rule, T0 + 59_999)).ok).toBe(false);
    expect(await takeStoredRate("export", "alice", rule, T0 + 60_000)).toEqual({ ok: true });
    expect(counters.rows).toEqual([{ userId: "alice", bucket: "export", windowStart: T0 + 60_000, count: 1 }]);
  });

  it("does not stretch the window when a refused call is made: it ends when it was going to", async () => {
    for (let i = 0; i < 3; i++) await takeStoredRate("export", "alice", rule, T0);
    for (let i = 0; i < 20; i++) await takeStoredRate("export", "alice", rule, T0 + 30_000 + i);
    expect(await takeStoredRate("export", "alice", rule, T0 + 60_000)).toEqual({ ok: true });
  });

  it("counts each person and each kind of action apart", async () => {
    for (let i = 0; i < 3; i++) await takeStoredRate("export", "alice", rule, T0);
    expect((await takeStoredRate("export", "alice", rule, T0)).ok).toBe(false);
    expect((await takeStoredRate("export", "bob", rule, T0)).ok).toBe(true);
    expect((await takeStoredRate("avatar", "alice", rule, T0)).ok).toBe(true);
  });

  it("removes the rows whose window ended more than a day ago, at most every ten minutes", async () => {
    await takeStoredRate("export", "old", rule, T0);
    await takeStoredRate("export", "alice", rule, T0 + 25 * 60 * 60_000);
    expect(counters.rows.map((r) => r.userId)).toEqual(["alice"]);
  });

  it("removes a caller's old rows as well, when nobody signs up for the newsletter any more", async () => {
    counters.callerRows.push({ userId: "caller:old", bucket: "waitlist", windowStart: T0, count: 1 });
    await takeStoredRate("export", "alice", rule, T0 + 50 * 60 * 60_000);
    expect(counters.callerRows).toEqual([]);
  });
});

describe("a restart of the container", () => {
  it("does not reset the count: the rows are the database's, and a fresh process reads them", async () => {
    for (let i = 0; i < 3; i++) await takeStoredRate("export", "alice", rule, T0 + i);
    // A new process: the module is loaded again, with nothing in memory, over the same table
    vi.resetModules();
    const fresh = await import("@/lib/stored-limits");
    expect((await fresh.takeStoredRate("export", "alice", rule, T0 + 1000)).ok).toBe(false);
    expect((await fresh.takeStoredRate("export", "bob", rule, T0 + 1000)).ok).toBe(true);
  });
});

describe("storedRateRefusal", () => {
  it("answers 429 with Retry-After in whole seconds, the retry time and a JSON error, once past the rule", async () => {
    const real = { max: 2, windowMs: 90_500 };
    expect(await storedRateRefusal("export", "alice", real)).toBeNull();
    expect(await storedRateRefusal("export", "alice", real)).toBeNull();
    const refused = (await storedRateRefusal("export", "alice", real))!;
    expect(refused.status).toBe(429);
    const seconds = Number(refused.headers.get("Retry-After"));
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(91);
    expect(refused.headers.get("content-type")).toContain("application/json");
    expect(await refused.json()).toEqual({ error: TOO_MANY_TIMES, retryAfter: seconds });
  });
});

describe("the named limits", () => {
  it("are whole, positive and each over a window of at least ten minutes", () => {
    for (const named of [CONVERSATION_RATE, AVATAR_RATE, EXPORT_RATE, JOIN_RATE]) {
      expect(Number.isInteger(named.max) && named.max > 0).toBe(true);
      expect(named.windowMs).toBeGreaterThanOrEqual(10 * 60_000);
    }
  });
});

describe("takeCallerRate", () => {
  it("counts a caller with no account in its own table, in the same fixed window, apart from the people's counters", async () => {
    const { takeCallerRate } = await import("@/lib/stored-limits");
    counters.callerRows.length = 0;
    for (let i = 0; i < 3; i++) expect(await takeCallerRate("waitlist", "caller:abc", rule, T0 + i * 1000)).toEqual({ ok: true });
    expect(await takeCallerRate("waitlist", "caller:abc", rule, T0 + 10_000)).toEqual({ ok: false, retryAfterMs: 50_000 });
    expect(await takeCallerRate("waitlist", "caller:def", rule, T0 + 10_000)).toEqual({ ok: true });
    expect(await takeCallerRate("waitlist", "caller:abc", rule, T0 + 60_000)).toEqual({ ok: true });
    expect(counters.rows).toEqual([]);
    expect(counters.callerRows.map((r) => [r.userId, r.count])).toEqual([["caller:abc", 1], ["caller:def", 1]]);
  });
});
