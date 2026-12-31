// @vitest-environment node
// Deleting an account does not end its suspension. A suspended person deletes their data through the real route and signs in again
// as the same Clerk user: they are still suspended, on the site and on the chat origin, they read why, and no account is made for
// them. It ends with its date, with 12 months when it had none, or with the lift. The real auth, the kit's own mapping, the real
// second factor, routes and script run over in-memory tables; only Clerk is faked.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base32Decode } from "@/lib/second-factor/base32";
import { hotp, stepAt } from "@/lib/second-factor/totp";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const { db, factors, session, kept, entries } = await vi.hoisted(async () => {
  // Set before the imports: which login runs is read when src/lib/auth.ts is loaded
  process.env.NEXT_PUBLIC_AUTH_MODE = "clerk";
  const { createFakeFilesDb } = await import("./fake-files-db");
  const { fakeSecondFactorDb } = await import("./fake-second-factor-db");
  return {
    db: createFakeFilesDb(),
    factors: fakeSecondFactorDb(),
    session: { clerkId: "user_alice", email: "alice@example.test", sid: "sess_1", jar: {} as Record<string, string> },
    kept: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
    entries: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: (name: string, value: string) => void (session.jar[name] = value) }),
}));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkId, sessionId: session.sid, sessionClaims: {} }) }));
/** The kit's own mapping of a Clerk user to an account, over the app's store. */
const mapped = async (store: never) => {
  const { resolveAppUser } = await import("@konrad-dahl/clerk-kit/core");
  const result = await resolveAppUser(session.clerkId, async () => ({ email: session.email, emailVerified: true, name: "Alice" }), store, async () => false);
  return result.kind === "user" ? result.user : null;
};
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ createClerkAuth: ({ store }: { store: never }) => ({ getAppUser: () => mapped(store) }), deleteClerkUser: vi.fn() }));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: ({ store }: { store: never }) => ({ authenticate: () => mapped(store) }) }));
vi.mock("@/lib/session-sync", () => ({ syncSession: async (user: unknown) => user }));
vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/prisma", () => {
  const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
  const removeKept = (hit: Record<string, unknown>[]) => {
    for (const row of hit) kept.splice(kept.indexOf(row), 1);
    return { count: hit.length };
  };
  const prisma = {
    ...db.prisma,
    twoFactor: factors.twoFactor,
    twoFactorBackupCode: factors.twoFactorBackupCode,
    passkey: factors.passkey,
    webauthnChallenge: factors.webauthnChallenge,
    voiceParticipant: { findMany: async () => [] },
    securityEvent: { create: async () => ({}), deleteMany: async () => ({ count: 0 }), findMany: async () => [] },
    $transaction: (work: unknown) => (typeof work === "function" ? factors.$transaction(work as never) : Promise.all(work as Promise<unknown>[])),
    user: {
      ...db.prisma.user,
      findUnique: async ({ where }: { where: { id?: string; clerkId?: string } }) => db.users.find((u) => (where.id ? u.id === where.id : u.clerkId === where.clerkId)) ?? null,
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        db.addUser(data.id as string, data.name as string);
        return Object.assign(db.users.find((u) => u.id === data.id)!, data);
      },
      // As the database answers a delete whose condition no row meets
      delete: async ({ where }: { where: Record<string, unknown> }) => {
        const row = db.users.find((u) => Object.entries(where).every(([column, value]) => same((u as Record<string, unknown>)[column], value)));
        if (!row) throw new Error("No record was found for a delete");
        return db.prisma.user.delete({ where: { id: row.id as string } });
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(db.users.find((u) => u.id === where.id)!, data),
    },
    suspensionEntry: { create: async ({ data }: { data: Record<string, unknown> }) => void entries.push(data) },
    suspensionAfterDeletion: {
      upsert: async ({ where, create, update }: { where: { clerkIdHash: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        const row = kept.find((k) => k.clerkIdHash === where.clerkIdHash);
        if (row) return Object.assign(row, update);
        kept.push({ ...create });
        return create;
      },
      findFirst: async ({ where }: { where: { clerkIdHash: { in: string[] }; suspendedUntil: { gt: Date } } }) =>
        kept.find((k) => where.clerkIdHash.in.includes(k.clerkIdHash) && k.suspendedUntil > where.suspendedUntil.gt) ?? null,
      deleteMany: async ({ where }: { where: { id?: string; suspendedUntil: { gt?: Date; lte?: Date } } }) =>
        removeKept(
          kept.filter((k) => (where.id === undefined || k.id === where.id) && (where.suspendedUntil.gt ? k.suspendedUntil > where.suspendedUntil.gt : k.suspendedUntil <= where.suspendedUntil.lte!)),
        ),
    },
  };
  return { prisma };
});

import { deleteClerkUser } from "@konrad-dahl/clerk-kit/next";
import * as script from "../../scripts/suspend-account.mjs";
import { DELETE as DELETE_DATA } from "@/app/api/user/data/route";
import { DELETE as DELETE_SIGN_IN } from "@/app/api/user/delete/route";
import { GET as EXPORT } from "@/app/api/user/export/route";
import { POST as SETUP } from "@/app/api/user/second-factor/totp/setup/route";
import { POST as CONFIRM } from "@/app/api/user/second-factor/totp/confirm/route";
import { getAcceptedUser, getSessionState } from "@/lib/auth";
import { signChatSession } from "@/lib/chat-session";
import { setClerkApi } from "@/lib/clerk-api";
import { prisma } from "@/lib/prisma";
import { mac } from "@/lib/second-factor/crypto";
import { purgeEndedSuspensions } from "@/lib/suspension-after-deletion";

type Handler = (request: NextRequest) => Promise<Response>;
const call = async (handler: Handler, method: "GET" | "POST" | "DELETE", body?: unknown) => {
  const cookie: Record<string, string> = session.jar.thecord_2fa ? { cookie: `thecord_2fa=${session.jar.thecord_2fa}` } : {};
  const response = await handler(
    new NextRequest("http://localhost:3000/api/user", { method, headers: { "content-type": "application/json", ...cookie }, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Row };
};

const NOW = new Date("2026-12-31T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const KEY = Buffer.alloc(32, 3).toString("base64");
const refused = { status: 403, body: { error: "account_suspended" } };

const alice = () => db.users.find((u) => u.clerkId === "user_alice") as Row | undefined;
const suspend = (until: Date | null, reason = "Spam") => Object.assign(alice()!, { suspendedAt: NOW, suspendedUntil: until, suspensionReason: reason });
const lift = (userId: string) => script.lift({ $transaction: (work: (tx: unknown) => unknown) => work(prisma) } as never, { userId }, new Date());

async function enrol() {
  const setup = await call(SETUP, "POST");
  expect(setup.status, JSON.stringify(setup.body)).toBe(200);
  expect((await call(CONFIRM, "POST", { code: hotp(base32Decode(setup.body.secret as string), stepAt(Date.now())) })).status).toBe(200);
}

/** The person comes back as the same Clerk user, in a new session. */
function signInAgain() {
  session.sid = "sess_2";
  session.jar = {};
}

async function deleteAndReturn(handler: Handler = DELETE_DATA) {
  const deleted = await call(handler, "DELETE");
  expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
  expect(alice()).toBeUndefined();
  signInAgain();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("TWO_FACTOR_KEY", KEY);
  vi.stubEnv("TWO_FACTOR_KEY_PREVIOUS", "");
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test_x");
  vi.stubEnv("BETA_CLOSED", "");
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.stubEnv("CHAT_ORIGIN", "https://chat.example.test");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  setClerkApi({ getUser: async () => ({ status: "unavailable" }), getSession: async () => ({ status: "active" }) });
  vi.mocked(deleteClerkUser).mockClear();
  db.reset();
  kept.length = 0;
  entries.length = 0;
  for (const table of [factors.twoFactor, factors.twoFactorBackupCode, factors.passkey, factors.webauthnChallenge]) table.rows = [];
  db.addUser("alice", "Alice");
  Object.assign(db.users[0], { clerkId: "user_alice", sealedEmail: session.email, orphanedAt: null, suspendedAt: null, suspendedUntil: null, suspensionReason: null });
  session.sid = "sess_1";
  session.jar = {};
  await enrol();
});
afterEach(() => {
  setClerkApi();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a suspended person who deletes their account and signs in again", () => {
  it.each([
    ["their data here", DELETE_DATA],
    ["their data and the sign-in, which Clerk then kept", DELETE_SIGN_IN],
  ] as const)("is still suspended after deleting %s, reads why, and is given no account", async (_what, handler) => {
    const until = new Date(NOW.getTime() + 7 * DAY);
    suspend(until);
    await deleteAndReturn(handler);

    // The pages: the same facts as before, the id to give with an objection, and no account whose data could be fetched
    const state = await getSessionState(new Headers());
    expect(state).toEqual({ user: null, betaClosed: false, suspended: expect.objectContaining({ id: "alice", suspendedAt: NOW, suspendedUntil: until, suspensionReason: "Spam" }) });
    expect(state.turnedAway).toBeUndefined();
    // The routes: the one that would write a new row, the person's own data, and one outside the proxy
    for (const [route, method] of [[SETUP, "POST"], [EXPORT, "GET"], [DELETE_DATA, "DELETE"], [DELETE_SIGN_IN, "DELETE"]] as const) expect(await call(route, method)).toEqual(refused);
    expect((await getAcceptedUser(new Headers(), { outsideProxy: true })).refusal?.status).toBe(403);
    expect(db.users).toEqual([]);
  });

  it("is refused on the chat origin with a session from before", async () => {
    suspend(null);
    await deleteAndReturn();
    const headers = new Headers({ host: "chat.example.test", cookie: `thecord_chat=${signChatSession({ clerkId: "user_alice", sessionId: "sess_9" })}` });
    expect(await getSessionState(headers)).toMatchObject({ user: null, suspended: { id: "alice" } });
  });

  it("leaves a keyed hash of the Clerk id, the dates and the reason, and neither the id nor the address", async () => {
    suspend(new Date(NOW.getTime() + DAY));
    await deleteAndReturn();
    expect(kept).toEqual([{ id: "alice", clerkIdHash: mac("suspended-clerk-id", "user_alice"), suspendedAt: NOW, suspendedUntil: new Date(NOW.getTime() + DAY), suspensionReason: "Spam" }]);
    expect(JSON.stringify(kept)).not.toMatch(/user_alice|example\.test/);
  });

  it("gets a new account once the end has passed, and the hash is cleared away", async () => {
    const until = new Date(NOW.getTime() + 7 * DAY);
    suspend(until);
    await deleteAndReturn();
    vi.setSystemTime(until.getTime() - 1);
    expect(await purgeEndedSuspensions()).toBe(0);
    expect(await call(SETUP, "POST")).toEqual(refused);
    vi.setSystemTime(until);
    await enrol();
    expect(alice()?.id).not.toBe("alice");
    expect(await purgeEndedSuspensions()).toBe(1);
    expect(kept).toEqual([]);
  });

  it("is remembered for 12 months when the suspension had no end", async () => {
    suspend(null);
    await deleteAndReturn();
    vi.setSystemTime(new Date("2027-12-31T09:59:59Z"));
    expect((await getSessionState(new Headers())).suspended?.suspendedUntil).toEqual(new Date("2027-12-31T10:00:00Z"));
    vi.setSystemTime(new Date("2027-12-31T10:00:00Z"));
    expect((await getSessionState(new Headers())).user).not.toBeNull();
  });

  it("is still recognised while the application key is being changed", async () => {
    suspend(null);
    await deleteAndReturn();
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 4).toString("base64"));
    vi.stubEnv("TWO_FACTOR_KEY_PREVIOUS", KEY);
    expect((await getSessionState(new Headers())).suspended?.id).toBe("alice");
  });

  it("is let in by the lift, with the id the account had, and the history says so without naming anybody", async () => {
    suspend(null);
    await deleteAndReturn();
    await lift("alice");
    expect(kept).toEqual([]);
    expect(entries).toEqual([{ userId: null, action: "LIFTED", createdAt: NOW }]);
    await enrol();
    expect(alice()).toMatchObject({ clerkId: "user_alice" });
    await expect(lift("alice")).rejects.toThrow(script.Refused);
  });
});

describe("a deletion that has nothing to carry on", () => {
  it.each([
    ["who was never suspended", null, null],
    ["whose suspension is over", new Date(NOW.getTime() - 2 * DAY), new Date(NOW.getTime() - DAY)],
  ])("of a person %s leaves nothing, and they may start again", async (_what, suspendedAt, suspendedUntil) => {
    Object.assign(alice()!, { suspendedAt, suspendedUntil, suspensionReason: suspendedAt && "Spam" });
    await deleteAndReturn();
    expect(kept).toEqual([]);
    await enrol();
    expect(alice()).toBeDefined();
  });

  it("does not stop anybody else who is new", async () => {
    suspend(null);
    await deleteAndReturn();
    session.clerkId = "user_carol";
    try {
      expect((await getSessionState(new Headers())).user).toMatchObject({ clerkId: "user_carol" });
    } finally {
      session.clerkId = "user_alice";
    }
  });
});

it("a suspension written while the person deletes the account stops the deletion, and the next try carries it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  // The route has read the row and asks which servers the person owns: the script writes now. The row it read is a copy
  const findUnique = prisma.user.findUnique;
  prisma.user.findUnique = (async (query: never) => {
    const row = await findUnique(query);
    return row && { ...row };
  }) as never;
  const findMany = prisma.server.findMany;
  prisma.server.findMany = (async (query: never) => {
    suspend(null);
    return findMany(query);
  }) as never;
  try {
    expect((await call(DELETE_DATA, "DELETE")).status).toBe(500);
  } finally {
    prisma.server.findMany = findMany;
  }
  expect(alice()).toBeDefined();
  await deleteAndReturn();
  prisma.user.findUnique = findUnique;
  expect(await call(SETUP, "POST")).toEqual(refused);
});
