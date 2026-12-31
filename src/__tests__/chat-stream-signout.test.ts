// @vitest-environment node
// Signing out closes the chat's open streams within a minute, on the chat host. Nothing of Clerk's runs there, so the session a
// stream was opened under comes from the chat cookie. Both stream routes run for real behind the real gates (the chat session,
// the second factor, the terms) with the guard on its own timer; only Clerk's answers and the database are made up.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClerkSessionAnswer } from "@/lib/clerk-api";
import { setClerkApi } from "@/lib/clerk-api";
import { resetLiveSessions, signChatSession } from "@/lib/chat-session";
import { listStreams, resetLimits } from "@/lib/limits";
import { resetStreamGuard, setGuardHooks } from "@/lib/realtime/stream-guard";
import { signProof } from "@/lib/second-factor/proof";
import { TERMS_VERSION } from "@/lib/terms";
import { endSuspendedConnections } from "@/lib/suspension-watch";
import { GET as CHAT_ME } from "@/app/api/chat/me/route";
import { GET as ME_STREAM } from "@/app/api/me/stream/route";
import { GET as SERVER_STREAM } from "@/app/api/servers/[id]/stream/route";

// Set before the imports: which login runs is read when src/lib/auth.ts is loaded, and the suite's default is the demo login
const world = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_AUTH_MODE = "clerk";
  return { headers: new Headers(), termsVersion: "", onFactorCheck: () => {}, suspension: {} as { suspendedAt?: Date; suspendedUntil?: Date } };
});

vi.mock("next/headers", () => ({ headers: async () => world.headers, cookies: async () => ({ set: () => undefined }) }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => {
    throw new Error("Clerk has no context on the chat host");
  },
  clerkMiddleware: () => () => undefined,
}));
// The sign-in kit is Clerk's side of the main host: nothing on the chat host reads a session through it
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ createClerkAuth: () => ({ getAppUser: async () => null }) }));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => ({ authenticate: async () => null }) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: async () => ({ id: "u1", clerkId: "user_1", sealedEmail: "a@example.se", orphanedAt: null, termsVersion: world.termsVersion, ...world.suspension }),
      // What the suspension's watch asks: which of the people who hold a stream are suspended now
      findMany: async ({ where }: { where: { AND: [unknown, { OR: [{ id: { in: string[] } }, unknown] }] } }) => {
        const { suspendedAt, suspendedUntil } = world.suspension;
        const now = suspendedAt && (!suspendedUntil || suspendedUntil.getTime() > Date.now());
        return now && where.AND[1].OR[0].id.in.includes("u1") ? [{ id: "u1", voice: null }] : [];
      },
    },
  },
}));
vi.mock("@/lib/session-sync", () => ({ syncSession: async (user: unknown) => user }));
vi.mock("@/lib/second-factor/store", () => ({
  hasFactor: async () => {
    world.onFactorCheck();
    return true;
  },
}));
vi.mock("@/lib/rbac", () => ({ getServerMember: async () => ({ id: "m1", role: "GUEST" }) }));
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());
vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());

const HOST = "chat.thecord.konradsystems.se";
const T0 = Date.UTC(2026, 11, 27, 12, 0, 0);
/** What the documents promise: a stream closes within a minute of the Clerk session ending. */
const MINUTE = 60_000;

const clerk = { session: { status: "active" } as ClerkSessionAnswer };
const ended: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.stubEnv("CHAT_ORIGIN", `https://${HOST}`);
  resetStreamGuard();
  resetLiveSessions();
  resetLimits();
  ended.length = 0;
  clerk.session = { status: "active" };
  setClerkApi({
    getUser: async () => ({
      status: "found",
      user: { id: "user_1", banned: false, email: "a@example.se", emailVerified: true, name: "A", secondFactor: false, backupCodes: false, passkeys: [] },
    }),
    getSession: async () => clerk.session,
  });
  setGuardHooks({ sessionEnded: (stream) => void ended.push(String(stream.sessionId)), userRead: () => {} });
  world.termsVersion = TERMS_VERSION;
  world.onFactorCheck = () => {};
  world.suspension = {};
  const chat = signChatSession({ clerkId: "user_1", sessionId: "sess_1" });
  const proof = signProof({ userId: "u1", sessionId: "sess_1", verifiedAt: T0, renewedAt: T0 });
  world.headers = new Headers({ host: HOST, cookie: `thecord_chat=${chat}; thecord_2fa=${proof}` });
});

afterEach(() => {
  resetStreamGuard();
  resetLimits();
  setClerkApi();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const openServer = () => SERVER_STREAM(new NextRequest(`https://${HOST}/api/servers/s1/stream`), { params: Promise.resolve({ id: "s1" }) });
const openMe = () => ME_STREAM(new NextRequest(`https://${HOST}/api/me/stream`));

/** Reads a stream to its end; `closed` turns true when the server has ended it. */
function watch(response: Response) {
  const state = { closed: false };
  const reader = response.body!.getReader();
  void (async () => {
    while (!(await reader.read()).done);
    state.closed = true;
  })();
  return state;
}

describe("a sign-out while the chat's streams are open", () => {
  it("opens both streams under the Clerk session of the chat cookie", async () => {
    expect([(await openServer()).status, (await openMe()).status]).toEqual([200, 200]);
    expect(listStreams().map((s) => [s.kind, s.sessionId])).toEqual([
      ["server", "sess_1"],
      ["me", "sess_1"],
    ]);
  });

  it("closes both within a minute, and leaves them open while the session is active", async () => {
    const streams = [watch(await openServer()), watch(await openMe())];
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(streams.map((s) => s.closed)).toEqual([false, false]);

    clerk.session = { status: "ended" };
    await vi.advanceTimersByTimeAsync(MINUTE);

    expect(streams.map((s) => s.closed)).toEqual([true, true]);
    expect(listStreams()).toHaveLength(0);
    expect(ended).toEqual(["sess_1"]);
  });

  it("refuses the reconnection that follows, although a request just before had seen the session active", async () => {
    const stream = watch(await openMe());
    // Signed out 45 seconds in: the stream's own opening saw the session active less than a minute ago
    await vi.advanceTimersByTimeAsync(45_000);
    clerk.session = { status: "ended" };
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stream.closed).toBe(true);

    // The browser reconnects by itself after the 3 seconds the stream asked for
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await openMe()).status).toBe(401);
    expect((await openServer()).status).toBe(401);
    expect(listStreams()).toHaveLength(0);
  });

  it("gives no stream to a session that ends while the request is being checked", async () => {
    // The gates have seen the session active; by the time the stream reads it, that answer has run out and Clerk says ended
    world.onFactorCheck = () => {
      clerk.session = { status: "ended" };
      vi.setSystemTime(Date.now() + 61_000);
    };
    for (const open of [openMe, openServer]) {
      clerk.session = { status: "active" };
      resetLiveSessions();
      expect((await open()).status).toBe(401);
    }
    expect(listStreams()).toHaveLength(0);
  });
});

describe("a suspension while the chat's streams are open", () => {
  it("closes both at the next look, refuses the reconnection on the chat host, and lets it in when the end has passed", async () => {
    const streams = [watch(await openServer()), watch(await openMe())];
    await endSuspendedConnections();
    await vi.advanceTimersByTimeAsync(0);
    expect(streams.map((s) => s.closed)).toEqual([false, false]);

    world.suspension = { suspendedAt: new Date(), suspendedUntil: new Date(Date.now() + MINUTE) };
    await endSuspendedConnections();
    await vi.advanceTimersByTimeAsync(0);
    expect(streams.map((s) => s.closed)).toEqual([true, true]);
    expect(listStreams()).toHaveLength(0);

    for (const answer of [await openMe(), await openServer(), await CHAT_ME(new NextRequest(`https://${HOST}/api/chat/me`, { headers: world.headers }))]) {
      expect(answer.status).toBe(403);
      expect(await answer.json()).toEqual({ error: "account_suspended" });
    }

    await vi.advanceTimersByTimeAsync(MINUTE);
    expect((await openMe()).status).toBe(200);
  });
});
