// @vitest-environment node
// The security log: one test per kind of event, the browser that is new and the one that is not, what is kept for 12
// months, and that the log reads as the person's own. The sign-in sync runs for real over a fake Clerk and an in-memory table.
// The session that ended is tested with the stream guard (stream-guard.test.ts) and the step-up with the export (below).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClerkUserState } from "@/lib/clerk-api";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ events: [] as Row[], users: new Map<string, Row>(), seq: 0 }));

vi.mock("@/lib/prisma", () => {
  const time = (value: unknown) => (value as Date).getTime();
  const inWhere = (row: Row, where: Row) =>
    Object.entries(where).every(([key, want]) => {
      if (want && typeof want === "object" && "gte" in want) return time(row[key]) >= time((want as { gte: Date }).gte);
      if (want && typeof want === "object" && "lt" in want) return time(row[key]) < time((want as { lt: Date }).lt);
      return row[key] === want;
    });
  return {
    prisma: {
      securityEvent: {
        create: async ({ data }: { data: Row }) => void db.events.push({ id: `e${++db.seq}`, createdAt: new Date(), ...data }),
        findFirst: async ({ where }: { where: Row }) => db.events.find((event) => inWhere(event, where)) ?? null,
        findMany: async ({ where, take }: { where: Row; take?: number }) =>
          db.events
            .filter((event) => inWhere(event, where))
            .sort((a, b) => time(b.createdAt) - time(a.createdAt) || (String(a.id) < String(b.id) ? 1 : -1))
            .slice(0, take ?? Infinity),
        deleteMany: async ({ where }: { where: Row }) => {
          const keep = db.events.filter((event) => !inWhere(event, where));
          const count = db.events.length - keep.length;
          db.events.splice(0, db.events.length, ...keep);
          return { count };
        },
      },
      user: {
        update: async ({ where, data }: { where: { id: string }; data: Row }) => {
          const row = db.users.get(where.id)!;
          Object.assign(row, data);
          return row;
        },
      },
    },
  };
});

import { setClerkApi } from "@/lib/clerk-api";
import { BROWSER_HEADER } from "@/lib/browser-id";
import { recordSecurityChanges, resetSessionSync, syncSession } from "@/lib/session-sync";
import {
  SECURITY_EVENT_KINDS,
  browserLabel,
  hashBrowserId,
  listSecurityEvents,
  purgeSecurityEvents,
  recordSecurityEvent,
  retentionCutoff,
} from "@/lib/security-events";
import { dictionary } from "@/i18n/dictionary";

const clerkState = (over: Partial<ClerkUserState> = {}): ClerkUserState => ({
  id: "user_1",
  banned: false,
  email: "a@example.test",
  emailVerified: true,
  name: "A",
  secondFactor: false,
  backupCodes: false,
  passkeys: [],
  ...over,
});

let clerk: ClerkUserState;
const person = () => db.users.get("u1")!;
const kinds = () => db.events.map((event) => event.kind);
const UA = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";

beforeEach(() => {
  db.events.length = 0;
  db.users.clear();
  db.seq = 0;
  db.users.set("u1", { id: "u1", clerkId: "user_1", email: "a@example.test", sealedEmail: "a@example.test", name: "A", orphanedAt: null, securityState: null });
  clerk = clerkState();
  resetSessionSync();
  setClerkApi({ getUser: async () => ({ status: "found", user: clerk }), getSession: async () => ({ status: "active" }) });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const signIn = (sessionId: string, browserId: string | null = "b".repeat(32)) =>
  syncSession(person() as never, { sessionId, browserId, userAgent: UA });

describe("sign-in from a new browser", () => {
  it("is logged the first time a browser is seen, with its name and a hash of its id, never the id", async () => {
    await signIn("s1");
    expect(kinds()).toEqual(["SIGN_IN_NEW_BROWSER"]);
    expect(db.events[0]).toMatchObject({ userId: "u1", detail: "Firefox on Linux", browserHash: hashBrowserId("b".repeat(32)) });
    expect(JSON.stringify(db.events)).not.toContain("b".repeat(32));
  });

  it("is not logged again for the same browser in another session, and is for another browser", async () => {
    await signIn("s1");
    await signIn("s2");
    expect(kinds()).toEqual(["SIGN_IN_NEW_BROWSER"]);
    await signIn("s3", "c".repeat(32));
    expect(kinds()).toEqual(["SIGN_IN_NEW_BROWSER", "SIGN_IN_NEW_BROWSER"]);
  });

  it("is a different browser for each account: a browser seen by someone else is new here", async () => {
    db.events.push({ id: "x", userId: "someone-else", kind: "SIGN_IN_NEW_BROWSER", browserHash: hashBrowserId("b".repeat(32)), createdAt: new Date() });
    await signIn("s1");
    expect(db.events.filter((event) => event.userId === "u1")).toHaveLength(1);
  });

  it("is not logged by a request that carries no browser id", async () => {
    await signIn("s1", null);
    expect(kinds()).toEqual([]);
  });
});

describe("a second factor, a passkey and the backup codes", () => {
  it("only keeps what is seen the first time, and logs nothing", async () => {
    clerk = clerkState({ secondFactor: true, backupCodes: true, passkeys: ["pk1"] });
    await recordSecurityChanges(person() as never, clerk);
    expect(kinds()).toEqual([]);
    expect(person().securityState).toEqual({ secondFactor: true, backupCodes: true, passkeys: ["pk1"] });
  });

  it("logs a second factor that was added, then one that was removed", async () => {
    await recordSecurityChanges(person() as never, clerkState());
    await recordSecurityChanges(person() as never, clerkState({ secondFactor: true }));
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED"]);
    await recordSecurityChanges(person() as never, clerkState({ secondFactor: true }));
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED"]); // seen already
    await recordSecurityChanges(person() as never, clerkState({ secondFactor: false }));
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "SECOND_FACTOR_REMOVED"]);
  });

  it("logs a passkey that was added, then one that was removed", async () => {
    await recordSecurityChanges(person() as never, clerkState({ passkeys: ["pk1"] }));
    await recordSecurityChanges(person() as never, clerkState({ passkeys: ["pk1", "pk2"] }));
    expect(kinds()).toEqual(["PASSKEY_ADDED"]);
    await recordSecurityChanges(person() as never, clerkState({ passkeys: ["pk2"] }));
    expect(kinds()).toEqual(["PASSKEY_ADDED", "PASSKEY_REMOVED"]);
  });

  it("does not guess at passkeys when Clerk does not list them", async () => {
    await recordSecurityChanges(person() as never, clerkState({ passkeys: ["pk1"] }));
    await recordSecurityChanges(person() as never, clerkState({ passkeys: null }));
    expect(kinds()).toEqual([]);
    expect((person().securityState as { passkeys: string[] }).passkeys).toEqual(["pk1"]);
  });

  it("logs backup codes that were made", async () => {
    await recordSecurityChanges(person() as never, clerkState());
    await recordSecurityChanges(person() as never, clerkState({ backupCodes: true }));
    expect(kinds()).toEqual(["BACKUP_CODES_REGENERATED"]);
  });

  it("is seen at the sign-in of the next session, with the other things the sign-in does", async () => {
    await signIn("s1");
    clerk = clerkState({ secondFactor: true, passkeys: ["pk9"] });
    await signIn("s2");
    expect(kinds()).toEqual(["SIGN_IN_NEW_BROWSER", "SECOND_FACTOR_ADDED", "PASSKEY_ADDED"]);
  });
});

describe("the log", () => {
  it("has a kind for every event the card names, in the schema, the migration and both languages", () => {
    expect([...SECURITY_EVENT_KINDS].sort()).toEqual(
      [
        "ACCOUNT_RESTORED",
        "ACCOUNT_SUSPENDED",
        "BACKUP_CODES_REGENERATED",
        "BACKUP_CODE_USED",
        "PASSKEY_ADDED",
        "PASSKEY_REMOVED",
        "SECOND_FACTOR_ADDED",
        "SECOND_FACTOR_LOCKED",
        "SECOND_FACTOR_REMOVED",
        "SESSION_ENDED",
        "SIGN_IN_NEW_BROWSER",
        "STEP_UP_USED",
      ].sort(),
    );
    const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");
    // The first migration made the enum, the second added the kinds of TheCord's own second step, the third those of a suspension
    const migration = ["20261216140000_security_events", "20261225090000_security_events_second_step", "20261231200000_account_suspension"]
      .map((name) => readFileSync(join(__dirname, `../../prisma/migrations/${name}/migration.sql`), "utf8"))
      .join("\n");
    const enumBody = /enum SecurityEventKind \{([^}]*)\}/.exec(schema)![1].split(/\s+/).filter(Boolean);
    expect(enumBody.sort()).toEqual([...SECURITY_EVENT_KINDS].sort());
    for (const kind of SECURITY_EVENT_KINDS) {
      expect(migration).toContain(`'${kind}'`);
      expect(dictionary.en.settings.securityKinds[kind]).toBeTruthy();
      expect(dictionary.sv.settings.securityKinds[kind]).toBeTruthy();
    }
  });

  it("reads as the person's own, newest first, without an id or a hash", async () => {
    db.events.push(
      { id: "a", userId: "u1", kind: "PASSKEY_ADDED", detail: null, browserHash: "h", createdAt: new Date("2026-12-01T10:00:00Z") },
      { id: "b", userId: "u1", kind: "SESSION_ENDED", detail: null, browserHash: "h", createdAt: new Date("2026-12-02T10:00:00Z") },
      { id: "c", userId: "u2", kind: "PASSKEY_REMOVED", detail: null, browserHash: null, createdAt: new Date("2026-12-03T10:00:00Z") },
    );
    const mine = await listSecurityEvents("u1", undefined, new Date("2026-12-15T00:00:00Z"));
    expect(mine.map((event) => event.kind)).toEqual(["SESSION_ENDED", "PASSKEY_ADDED"]);
    expect(Object.keys(mine[0]).sort()).toEqual(["at", "detail", "kind"]);
    expect(await listSecurityEvents("u1", 1, new Date("2026-12-15T00:00:00Z"))).toHaveLength(1);
  });

  it("keeps 12 months: an older event is not read and is deleted by the purge", async () => {
    const now = new Date("2026-12-15T12:00:00Z");
    expect(retentionCutoff(now).toISOString()).toBe("2025-12-15T12:00:00.000Z");
    db.events.push(
      { id: "old", userId: "u1", kind: "SESSION_ENDED", detail: null, browserHash: null, createdAt: new Date("2025-12-15T11:59:59Z") },
      { id: "edge", userId: "u1", kind: "SESSION_ENDED", detail: null, browserHash: null, createdAt: new Date("2025-12-15T12:00:00Z") },
      { id: "new", userId: "u2", kind: "SESSION_ENDED", detail: null, browserHash: null, createdAt: new Date("2026-12-01T00:00:00Z") },
    );
    expect((await listSecurityEvents("u1", undefined, now)).map((event) => event.at.toISOString())).toEqual(["2025-12-15T12:00:00.000Z"]);
    expect(await purgeSecurityEvents(now)).toBe(1);
    expect(db.events.map((event) => event.id).sort()).toEqual(["edge", "new"]);
  });

  it("never fails the request that writes it, and trims the line it keeps", async () => {
    await recordSecurityEvent("u1", "SESSION_ENDED", { detail: `  a\n  long   line ${"x".repeat(300)}` });
    expect(db.events[0].detail).toHaveLength(120);
    expect(db.events[0].detail).not.toMatch(/\n/);
    await expect(recordSecurityEvent("u1", "SESSION_ENDED", {}, { securityEvent: { create: async () => { throw new Error("down"); } } } as never)).resolves.toBeUndefined();
  });

  it("names a browser by its kind and system, and nothing else of the header", () => {
    expect(browserLabel(UA)).toBe("Firefox on Linux");
    expect(browserLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605 Version/17.0 Mobile Safari/604.1")).toBe("Safari on iOS");
    expect(browserLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36 Edg/120")).toBe("Edge on Windows");
    expect(browserLabel(null)).toBe("Unknown browser");
  });
});

describe("the browser header", () => {
  it("is the name the proxy sets, and the header a caller sends is replaced there", async () => {
    const { withBrowserId, browserIdFor } = await import("@/lib/browser-id");
    const sent = new Headers({ [BROWSER_HEADER]: "forged" });
    expect(withBrowserId(sent, "a".repeat(32)).get(BROWSER_HEADER)).toBe("a".repeat(32));
    expect(browserIdFor("a".repeat(32))).toEqual({ id: "a".repeat(32), fresh: false });
    expect(browserIdFor("not an id")).toMatchObject({ fresh: true });
    expect(browserIdFor(undefined).id).toMatch(/^[0-9a-f]{32}$/);
  });
});
