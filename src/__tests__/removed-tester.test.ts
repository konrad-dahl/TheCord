// @vitest-environment node
// A tester who is taken off the list while the beta is closed keeps the right to their data: they can still download it and
// delete it. The real auth, the real second factor and the real routes run over in-memory tables; only Clerk is faked. The
// person sets up their authenticator app while on the list, is taken off it, and then signs in with a new session.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base32Decode } from "@/lib/second-factor/base32";
import { hotp, stepAt } from "@/lib/second-factor/totp";
import { BetaClosedError } from "@/lib/beta";

const { db, factors, session } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  const { fakeSecondFactorDb } = await import("./fake-second-factor-db");
  return {
    db: createFakeFilesDb(),
    factors: fakeSecondFactorDb(),
    session: { userId: null as string | null, sid: "sess_1", jar: {} as Record<string, string> },
  };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: (name: string, value: string) => void (session.jar[name] = value) }),
}));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ sessionId: session.sid, sessionClaims: {} }) }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  // As the kit does for a Clerk user with no row: it asks the store to make one, and the closed beta refuses a stranger
  createClerkAuth: () => ({
    getAppUser: async () => {
      const user = db.users.find((u) => u.id === session.userId);
      if (!user && session.userId) throw new BetaClosedError();
      return user ?? null;
    },
  }),
  deleteClerkUser: vi.fn(),
}));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => ({ authenticate: async () => null }) }));
vi.mock("@/lib/session-sync", () => ({ syncSession: async (user: unknown) => user }));
vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    ...db.prisma,
    twoFactor: factors.twoFactor,
    twoFactorBackupCode: factors.twoFactorBackupCode,
    passkey: factors.passkey,
    webauthnChallenge: factors.webauthnChallenge,
    suspensionAfterDeletion: factors.suspensionAfterDeletion,
    $transaction: (work: unknown) => (typeof work === "function" ? factors.$transaction(work as never) : Promise.all(work as Promise<unknown>[])),
    // What the export reads of the person
    user: {
      ...db.prisma.user,
      findUnique: async ({ where }: { where: { id: string } }) => {
        const user = db.users.find((u) => u.id === where.id);
        return user ? { ...user, createdAt: new Date(), memberships: [], servers: [] } : null;
      },
    },
  },
}));

import { deleteClerkUser } from "@konrad-dahl/clerk-kit/next";
import { GET as EXPORT } from "@/app/api/user/export/route";
import { DELETE as DELETE_DATA } from "@/app/api/user/data/route";
import { DELETE as DELETE_SIGN_IN } from "@/app/api/user/delete/route";
import { POST as SETUP } from "@/app/api/user/second-factor/totp/setup/route";
import { POST as CONFIRM } from "@/app/api/user/second-factor/totp/confirm/route";
import { POST as VERIFY } from "@/app/api/user/second-factor/verify/route";
import { POST as TERMS } from "@/app/api/user/terms/route";

/** A file the person uploaded while a tester. */
const FILE = "11111111-1111-4111-8111-111111111111";

type Handler = (request: NextRequest) => Promise<Response>;
const call = async (handler: Handler, method: "GET" | "POST" | "DELETE", body?: unknown) => {
  const cookie: Record<string, string> = session.jar.thecord_2fa ? { cookie: `thecord_2fa=${session.jar.thecord_2fa}` } : {};
  const response = await handler(
    new NextRequest("http://localhost:3000/api/user", { method, headers: { "content-type": "application/json", ...cookie }, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

const codeFor = (secret: string) => hotp(base32Decode(secret), stepAt(Date.now()));
async function enrol() {
  const setup = await call(SETUP, "POST");
  expect(setup.status, JSON.stringify(setup.body)).toBe(200);
  const secret = setup.body.secret as string;
  expect((await call(CONFIRM, "POST", { code: codeFor(secret) })).status).toBe(200);
  return secret;
}

/** The owner takes the person off the list; they come back another day, in a new session with no proof. */
function takeOffTheList() {
  vi.stubEnv("TESTER_EMAILS", "bob@example.test");
  vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
  session.sid = "sess_2";
  session.jar = {};
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T10:00:00Z"));
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 3).toString("base64"));
  vi.stubEnv("BETA_CLOSED", "true");
  vi.stubEnv("TESTER_EMAILS", "alice@example.test, bob@example.test");
  vi.stubEnv("TESTER_DOMAINS", "");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  vi.mocked(deleteClerkUser).mockClear();
  db.reset();
  for (const table of [factors.twoFactor, factors.twoFactorBackupCode, factors.passkey, factors.webauthnChallenge, factors.suspensionAfterDeletion]) table.rows = [];
  for (const id of ["alice", "bob"]) {
    db.addUser(id, id);
    Object.assign(db.users.find((u) => u.id === id)!, { clerkId: `user_${id}`, email: `${id}@example.test`, sealedEmail: `${id}@example.test` });
  }
  db.addServer("bobs", "bob");
  db.addChannel("c1", "bobs");
  db.join("bob", "bobs", "OWNER");
  db.join("alice", "bobs");
  db.attachments.push({ id: FILE, uploaderId: "alice", channelId: "c1", conversationId: null, size: 65568, e2ee: true, e2eeSentAt: new Date(), createdAt: new Date() });
  session.userId = "alice";
  session.sid = "sess_1";
  session.jar = {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a tester taken off the list", () => {
  it("can still export their data, after showing the second factor", async () => {
    const secret = await enrol();
    takeOffTheList();

    expect((await call(EXPORT, "GET")).body).toEqual({ error: "second_factor_required", step: "verify" });
    expect((await call(VERIFY, "POST", { method: "code", code: codeFor(secret) })).status).toBe(200);
    const exported = await call(EXPORT, "GET");
    expect(exported.status, JSON.stringify(exported.body)).toBe(200);
    expect(exported.body.user.email).toBe("alice@example.test");
    expect(exported.body.attachments.map((f: { id: string }) => f.id)).toEqual([FILE]);
  });

  it.each([
    ["their data here", DELETE_DATA, 0],
    ["their data and the shared sign-in", DELETE_SIGN_IN, 1],
  ] as const)("can still delete %s", async (_what, handler, signInsDeleted) => {
    const secret = await enrol();
    takeOffTheList();
    expect((await call(VERIFY, "POST", { method: "code", code: codeFor(secret) })).status).toBe(200);

    const deleted = await call(handler, "DELETE");
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(db.users.map((u) => u.id)).toEqual(["bob"]);
    expect(deleteClerkUser).toHaveBeenCalledTimes(signInsDeleted);
  });

  it("who never set up a second factor sets one up, and then has both", async () => {
    takeOffTheList();
    expect((await call(EXPORT, "GET")).body).toEqual({ error: "second_factor_required", step: "enrol" });
    await enrol();
    expect((await call(EXPORT, "GET")).status).toBe(200);
    expect((await call(DELETE_DATA, "DELETE")).status).toBe(200);
    expect(db.users.map((u) => u.id)).toEqual(["bob"]);
  });

  it("gets nothing else: accepting the terms stays closed to them", async () => {
    await enrol();
    takeOffTheList();
    expect(await call(TERMS, "POST", {})).toEqual({ status: 403, body: { error: "beta_closed" } });
  });
});

describe("a person whose account is suspended", () => {
  const suspend = (columns: Record<string, unknown> = {}) => {
    vi.stubEnv("BETA_CLOSED", "");
    Object.assign(db.users.find((u) => u.id === "alice")!, { suspendedAt: new Date(), suspendedUntil: null, suspensionReason: "Spam", ...columns });
  };

  it("exports their data, the suspension and its reason included, and is refused the rest", async () => {
    await enrol();
    const entry = { action: "SUSPENDED", reason: "Spam", until: null, createdAt: new Date() };
    suspend({ suspensionEntries: [entry] });
    const exported = await call(EXPORT, "GET");
    expect(exported.status, JSON.stringify(exported.body)).toBe(200);
    expect(exported.body.attachments.map((f: { id: string }) => f.id)).toEqual([FILE]);
    expect(exported.body.moderation.account).toEqual([{ action: "SUSPENDED", reason: "Spam", until: null, at: entry.createdAt.toISOString() }]);
    expect(await call(TERMS, "POST", {})).toEqual({ status: 403, body: { error: "account_suspended" } });
  });

  it("who comes back in a new session shows the second factor and then has their data", async () => {
    const secret = await enrol();
    suspend();
    vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
    session.sid = "sess_2";
    session.jar = {};
    expect((await call(EXPORT, "GET")).body).toEqual({ error: "second_factor_required", step: "verify" });
    expect((await call(VERIFY, "POST", { method: "code", code: codeFor(secret) })).status).toBe(200);
    expect((await call(EXPORT, "GET")).status).toBe(200);
  });

  it.each([
    ["their data here", DELETE_DATA, 0],
    ["their data and the shared sign-in", DELETE_SIGN_IN, 1],
  ] as const)("deletes %s", async (_what, handler, signInsDeleted) => {
    await enrol();
    suspend();
    const deleted = await call(handler, "DELETE");
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(db.users.map((u) => u.id)).toEqual(["bob"]);
    expect(deleteClerkUser).toHaveBeenCalledTimes(signInsDeleted);
    // The suspension outlives the account (src/lib/suspension-after-deletion.ts)
    expect(factors.suspensionAfterDeletion.rows).toHaveLength(1);
  });
});

describe("a stranger with no account", () => {
  it("is turned away from the export, both deletions and the second factor", async () => {
    session.userId = "mallory";
    for (const [handler, method] of [[EXPORT, "GET"], [DELETE_DATA, "DELETE"], [DELETE_SIGN_IN, "DELETE"], [SETUP, "POST"], [VERIFY, "POST"]] as const) {
      expect(await call(handler, method)).toEqual({ status: 403, body: { error: "beta_closed" } });
    }
    expect(db.users.map((u) => u.id)).toEqual(["alice", "bob"]);
    expect(deleteClerkUser).not.toHaveBeenCalled();
  });
});
