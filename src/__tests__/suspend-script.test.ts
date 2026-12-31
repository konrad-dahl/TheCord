// @vitest-environment node
// scripts/suspend-account.mjs, the one way an account is suspended or restored: what it takes, what it refuses, that the change and
// its two traces are written together, and that it never asks for an address. The tables are in memory, and a transaction that throws
// leaves them as they were.
import { beforeEach, describe, expect, it } from "vitest";
import * as script from "../../scripts/suspend-account.mjs";
import { isSuspended } from "@/lib/suspension";

const { readArguments, requireOwner, suspend, lift, Refused } = script;
const NOW = new Date("2026-12-31T17:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

type Row = Record<string, unknown>;
type Standing = { suspendedAt: Date | null; suspendedUntil: Date | null; suspensionReason: string | null };
let user: Standing & Row;
let entries: Row[];
let events: Row[];
/** SuspensionAfterDeletion: the suspensions of accounts that are gone. */
let deleted: { id: string; suspendedUntil: Date }[];
let selected: string[];
let failEvents: boolean;

const tx = {
  user: {
    findUnique: async ({ where, select }: { where: { id: string }; select: Row }) => {
      selected.push(...Object.keys(select));
      return where.id === user.id ? { ...user } : null;
    },
    update: async ({ data, select }: { data: Row; select: Row }) => {
      selected.push(...Object.keys(select));
      Object.assign(user, data);
    },
  },
  suspensionAfterDeletion: {
    deleteMany: async ({ where }: { where: { id: string; suspendedUntil: { gt: Date } } }) => {
      const hit = deleted.filter((row) => row.id === where.id && row.suspendedUntil > where.suspendedUntil.gt);
      deleted = deleted.filter((row) => !hit.includes(row));
      return { count: hit.length };
    },
  },
  suspensionEntry: { create: async ({ data }: { data: Row }) => void entries.push(data) },
  securityEvent: {
    create: async ({ data }: { data: Row }) => {
      if (failEvents) throw new Error("the database went away");
      events.push(data);
    },
  },
};
const db = {
  $transaction: async (work: (client: typeof tx) => Promise<unknown>) => {
    const before = { user: { ...user }, entries: [...entries], events: [...events] };
    try {
      return await work(tx);
    } catch (error) {
      ({ user, entries, events } = before);
      throw error;
    }
  },
};

beforeEach(() => {
  user = { id: "u1", sealedEmail: "sealed", suspendedAt: null, suspendedUntil: null, suspensionReason: null };
  entries = [];
  events = [];
  deleted = [];
  selected = [];
  failEvents = false;
});

describe("the command line", () => {
  it("takes a user id, a reason and a number of days", () => {
    expect(readArguments(["suspend", "u1", "--reason", " Spam  to\n14 people ", "--days", "7"])).toEqual({ action: "suspend", userId: "u1", reason: "Spam to 14 people", days: 7 });
    expect(readArguments(["suspend", "u1", "--reason", "Spam"])).toMatchObject({ days: null });
    expect(readArguments(["lift", "u1"])).toEqual({ action: "lift", userId: "u1" });
  });

  it.each([
    [[]],
    [["ban", "u1"]],
    [["suspend"]],
    [["suspend", "--reason", "Spam"]],
    [["suspend", "u1"]],
    [["suspend", "u1", "--reason", "  "]],
    [["suspend", "u1", "--reason"]],
    [["suspend", "u1", "--reason", "x".repeat(501)]],
    [["suspend", "u1", "--reason", "wrote to anna@example.test"]],
    [["suspend", "u1", "--reason", "Spam", "--days", "0"]],
    [["suspend", "u1", "--reason", "Spam", "--days", "-1"]],
    [["suspend", "u1", "--reason", "Spam", "--days", "1.5"]],
    [["suspend", "u1", "--reason", "Spam", "--days", "week"]],
    [["suspend", "u1", "--reason", "Spam", "--day", "7"]],
    [["lift", "u1", "--reason", "Sorry"]],
  ])("refuses %j", (argv) => {
    expect(() => readArguments(argv)).toThrow(Refused);
  });
});

describe("suspending and lifting", () => {
  it("suspends for a number of days, with an entry and a line in the person's security log", async () => {
    const until = new Date(NOW.getTime() + 7 * DAY);
    expect(await suspend(db, { userId: "u1", reason: "Spam", days: 7 }, NOW)).toEqual(until);
    expect(user).toMatchObject({ suspendedAt: NOW, suspendedUntil: until, suspensionReason: "Spam" });
    expect(entries).toEqual([{ userId: "u1", action: "SUSPENDED", reason: "Spam", until, createdAt: NOW }]);
    expect(events).toEqual([{ userId: "u1", kind: "ACCOUNT_SUSPENDED", createdAt: NOW }]);
    expect([isSuspended(user, NOW), isSuspended(user, new Date(until.getTime() - 1)), isSuspended(user, until)]).toEqual([true, true, false]);
  });

  it("suspends with no end, and lifts it, and the history keeps both", async () => {
    await suspend(db, { userId: "u1", reason: "Spam", days: null }, NOW);
    expect(isSuspended(user, new Date(NOW.getTime() + 5000 * DAY))).toBe(true);
    await lift(db, { userId: "u1" }, NOW);
    expect(user).toMatchObject({ suspendedAt: null, suspendedUntil: null, suspensionReason: null });
    expect(entries.map((e) => e.action)).toEqual(["SUSPENDED", "LIFTED"]);
    expect(events.map((e) => e.kind)).toEqual(["ACCOUNT_SUSPENDED", "ACCOUNT_RESTORED"]);
  });

  it("keeps the day it began when one that is running is changed, and starts anew when the last one is over", async () => {
    await suspend(db, { userId: "u1", reason: "Spam", days: 1 }, NOW);
    const later = new Date(NOW.getTime() + DAY / 2);
    await suspend(db, { userId: "u1", reason: "More spam", days: 1 }, later);
    expect(user).toMatchObject({ suspendedAt: NOW, suspendedUntil: new Date(later.getTime() + DAY), suspensionReason: "More spam" });
    const after = new Date(NOW.getTime() + 10 * DAY);
    await suspend(db, { userId: "u1", reason: "Again", days: 1 }, after);
    expect(user.suspendedAt).toEqual(after);
  });

  it("refuses an id no account has, and a lift of an account that is not suspended now, and writes nothing", async () => {
    await expect(suspend(db, { userId: "user_clerk", reason: "Spam", days: 1 }, NOW)).rejects.toThrow(Refused);
    await expect(lift(db, { userId: "nobody" }, NOW)).rejects.toThrow(Refused);
    await expect(lift(db, { userId: "u1" }, NOW)).rejects.toThrow("not suspended now");
    expect([entries, events]).toEqual([[], []]);
  });

  it("lifts the suspension of an account that is deleted, by the id it had, with an entry that names nobody", async () => {
    deleted = [
      { id: "gone", suspendedUntil: new Date(NOW.getTime() + DAY) },
      { id: "other", suspendedUntil: new Date(NOW.getTime() + DAY) },
      { id: "over", suspendedUntil: NOW },
    ];
    await lift(db, { userId: "gone" }, NOW);
    expect(deleted.map((row) => row.id)).toEqual(["other", "over"]);
    expect(entries).toEqual([{ userId: null, action: "LIFTED", createdAt: NOW }]);
    expect(events).toEqual([]);
    await expect(lift(db, { userId: "over" }, NOW)).rejects.toThrow(Refused);
  });

  it("changes nothing when a part of it cannot be written", async () => {
    failEvents = true;
    await expect(suspend(db, { userId: "u1", reason: "Spam", days: 1 }, NOW)).rejects.toThrow();
    expect(user.suspendedAt).toBeNull();
    expect(entries).toEqual([]);
  });

  it("never asks the database for an address or a name", async () => {
    await suspend(db, { userId: "u1", reason: "Spam", days: 1 }, NOW);
    await lift(db, { userId: "u1" }, NOW);
    expect([...new Set(selected)].sort()).toEqual(["id", "suspendedAt", "suspendedUntil"]);
  });

  it("refuses the app's own database account, whose statements are not logged", async () => {
    await expect(requireOwner({ $queryRaw: async () => [{ owner: false }] })).rejects.toThrow(Refused);
    await expect(requireOwner({ $queryRaw: async () => [] })).rejects.toThrow(Refused);
    await requireOwner({ $queryRaw: async () => [{ owner: true }] });
  });
});
