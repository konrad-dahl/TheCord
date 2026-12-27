// @vitest-environment node
// Live streams end when the person's right to them does. The guard runs for real over the registry in lib/limits.ts and a
// fake Clerk client; the time is the test's. Each path: a session that ended, a user deleted at Clerk, a user banned there, a
// Clerk that cannot answer, the one-question-per-session and at-most-every-45-seconds rule, the 12-hour age, a second kind of
// stream held in the same list (a voice connection will be one), and the two real stream routes opening and closing.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClerkSessionAnswer, ClerkUserAnswer, ClerkUserState } from "@/lib/clerk-api";
import { setClerkApi } from "@/lib/clerk-api";
import { listStreams, registerStream } from "@/lib/limits";
import {
  MAX_STREAM_AGE_MS,
  RECHECK_MS,
  TICK_MS,
  endStreams,
  registerGuardedStream,
  resetStreamGuard,
  setGuardHooks,
  sweepStreams,
} from "@/lib/realtime/stream-guard";

const state = vi.hoisted(() => ({ sessionId: "sess_1" as string | null }));

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-tc-browser": "a".repeat(32) }) }));
vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("@/lib/second-factor/session", () => ({ readSession: async () => ({ sessionId: state.sessionId, impersonated: false }) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: { id: "u1", clerkId: "user_1" }, refusal: null }),
}));
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn(async () => ({ id: "m1", role: "GUEST" })) }));
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());

const T0 = Date.UTC(2026, 11, 15, 12, 0, 0);

const clerkUser = (over: Partial<ClerkUserState> = {}): ClerkUserState => ({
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

const clerk = {
  users: new Map<string, ClerkUserAnswer>(),
  sessions: new Map<string, ClerkSessionAnswer>(),
  userCalls: [] as string[],
  sessionCalls: [] as string[],
};

const ended: string[] = [];
const seen: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  resetStreamGuard();
  clerk.users.clear();
  clerk.sessions.clear();
  clerk.userCalls.length = 0;
  clerk.sessionCalls.length = 0;
  ended.length = 0;
  seen.length = 0;
  clerk.users.set("user_1", { status: "found", user: clerkUser() });
  clerk.users.set("user_2", { status: "found", user: clerkUser({ id: "user_2" }) });
  clerk.sessions.set("sess_1", { status: "active" });
  clerk.sessions.set("sess_2", { status: "active" });
  clerk.sessions.set("sess_3", { status: "active" });
  setClerkApi({
    getUser: async (id) => {
      clerk.userCalls.push(id);
      return clerk.users.get(id) ?? { status: "gone" };
    },
    getSession: async (id) => {
      clerk.sessionCalls.push(id);
      return clerk.sessions.get(id) ?? { status: "ended" };
    },
  });
  setGuardHooks({
    sessionEnded: (stream) => void ended.push(`${stream.personId}:${stream.sessionId}:${stream.browserHash}`),
    userRead: (personId) => void seen.push(personId),
  });
});

afterEach(() => {
  resetStreamGuard();
  setClerkApi();
  vi.useRealTimers();
});

const advance = async (ms: number) => {
  vi.setSystemTime(Date.now() + ms);
  await sweepStreams();
};

/** Opens a stream of `person` under a Clerk user and session; the returned list collects what closed it. */
function open(person: string, clerkId: string, sessionId: string | null, serverId: string | null = "s1", kind = "server") {
  const closed: string[] = [];
  registerGuardedStream(person, serverId, () => closed.push(`${person}:${sessionId}:${kind}`), { kind, clerkId, sessionId, browserHash: "hash-1" });
  return closed;
}

describe("a session that ended", () => {
  it("closes that session's streams within a minute, and no other session's, and logs the end once", async () => {
    const a = open("u1", "user_1", "sess_1");
    const b = open("u1", "user_1", "sess_1", null, "me");
    const other = open("u1", "user_1", "sess_2");
    clerk.sessions.set("sess_1", { status: "ended" });

    await advance(RECHECK_MS);

    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(other).toHaveLength(0);
    expect(ended).toEqual(["u1:sess_1:hash-1"]);
    expect(listStreams().map((s) => s.sessionId)).toEqual(["sess_2"]);
  });

  it("is told by Clerk that a session is gone entirely (404) the same way", async () => {
    const a = open("u1", "user_1", "sess_unknown");
    await advance(RECHECK_MS);
    expect(a).toHaveLength(1);
  });

  it("is still open just before the minute is up, and closed by the time it is: 45 seconds and a tick", async () => {
    const a = open("u1", "user_1", "sess_1");
    clerk.sessions.set("sess_1", { status: "ended" });
    await advance(RECHECK_MS - TICK_MS);
    expect(a).toHaveLength(0);
    await advance(TICK_MS);
    expect(a).toHaveLength(1);
    expect(RECHECK_MS + TICK_MS).toBeLessThanOrEqual(60_000);
  });
});

describe("a user who is gone or banned at Clerk", () => {
  it("has every stream closed, in every session, when the user was deleted", async () => {
    const closed = [open("u1", "user_1", "sess_1"), open("u1", "user_1", "sess_2", null, "me"), open("u2", "user_2", "sess_3")];
    clerk.users.set("user_1", { status: "gone" });
    await advance(RECHECK_MS);
    expect(closed.map((list) => list.length)).toEqual([1, 1, 0]);
    expect(ended.sort()).toEqual(["u1:sess_1:hash-1", "u1:sess_2:hash-1"]);
    expect(listStreams().map((s) => s.personId)).toEqual(["u2"]);
  });

  it("has every stream closed when the user is banned at Clerk", async () => {
    const a = open("u1", "user_1", "sess_1");
    clerk.users.set("user_1", { status: "found", user: clerkUser({ banned: true }) });
    await advance(RECHECK_MS);
    expect(a).toHaveLength(1);
    expect(listStreams()).toHaveLength(0);
  });
});

describe("a Clerk that cannot answer", () => {
  it("closes nothing, asks again at the next tick, and closes once it answers", async () => {
    const a = open("u1", "user_1", "sess_1");
    clerk.sessions.set("sess_1", { status: "unavailable" });
    clerk.users.set("user_1", { status: "unavailable" });
    await advance(RECHECK_MS);
    expect(a).toHaveLength(0);
    const asked = clerk.sessionCalls.length;
    await advance(TICK_MS);
    expect(clerk.sessionCalls.length).toBe(asked + 1); // not waiting another 45 seconds after a doubt

    clerk.users.set("user_1", { status: "found", user: clerkUser() });
    clerk.sessions.set("sess_1", { status: "ended" });
    await advance(TICK_MS);
    expect(a).toHaveLength(1);
  });
});

describe("how often Clerk is asked", () => {
  it("asks once per session however many streams it holds, and not again before 45 seconds are up", async () => {
    open("u1", "user_1", "sess_1");
    open("u1", "user_1", "sess_1", "s2");
    open("u1", "user_1", "sess_1", null, "me");
    for (let t = 0; t + TICK_MS < RECHECK_MS; t += TICK_MS) await advance(TICK_MS);
    expect(clerk.sessionCalls).toEqual([]); // 40 seconds in: nothing due yet
    await advance(TICK_MS); // 50 seconds
    expect(clerk.sessionCalls).toEqual(["sess_1"]);
    expect(clerk.userCalls).toEqual(["user_1"]);
    await advance(TICK_MS);
    await advance(TICK_MS);
    expect(clerk.sessionCalls).toEqual(["sess_1"]);
    await advance(RECHECK_MS);
    expect(clerk.sessionCalls).toEqual(["sess_1", "sess_1"]);
  });

  it("hands the Clerk user to the sign-in methods comparison on each answer", async () => {
    open("u1", "user_1", "sess_1");
    await advance(RECHECK_MS);
    expect(seen).toEqual(["u1"]);
  });

  it("does not ask about a stream that has no Clerk user (a demo user's)", async () => {
    const closed = open("demo", "mock-dev", null);
    registerGuardedStream("anon", "s1", () => closed.push("x"));
    await advance(RECHECK_MS * 3);
    expect(clerk.userCalls).toEqual([]);
    expect(closed).toHaveLength(0);
  });
});

describe("the age of a stream", () => {
  it("is closed at 12 hours, whatever Clerk says, and a stream opened since lives on", async () => {
    const old = open("u1", "user_1", "sess_1");
    await advance(MAX_STREAM_AGE_MS - 1);
    expect(old).toHaveLength(0);
    const fresh = open("u1", "user_1", "sess_1");
    await advance(1);
    expect(old).toHaveLength(1);
    expect(fresh).toHaveLength(0);
  });

  it("applies to a stream with no Clerk user as well", async () => {
    const closed: string[] = [];
    registerGuardedStream("demo", null, () => closed.push("demo"), { kind: "me" });
    await advance(MAX_STREAM_AGE_MS);
    expect(closed).toEqual(["demo"]);
  });
});

describe("a second kind of stream in the same list", () => {
  it("is closed by the same calls: a voice connection registered next to the chat stream", async () => {
    const chat = open("u1", "user_1", "sess_1");
    const voice = open("u1", "user_1", "sess_1", "s1", "voice");
    clerk.sessions.set("sess_1", { status: "ended" });
    await advance(RECHECK_MS);
    expect(chat).toHaveLength(1);
    expect(voice).toHaveLength(1);
  });

  it("is closed by endStreams for a server, and only that server's", () => {
    const here = open("u1", "user_1", "sess_1", "s1");
    const voice = open("u1", "user_1", "sess_1", "s1", "voice");
    const elsewhere = open("u1", "user_1", "sess_1", "s2");
    const mine = open("u1", "user_1", "sess_1", null, "me");
    expect(endStreams("u1", { serverId: "s1" })).toBe(2);
    expect([here.length, voice.length, elsewhere.length, mine.length]).toEqual([1, 1, 0, 0]);
    expect(endStreams("u1")).toBe(2);
    expect(listStreams()).toHaveLength(0);
  });

  it("does not take another person's", () => {
    open("u1", "user_1", "sess_1");
    const theirs = open("u2", "user_2", "sess_3");
    endStreams("u1");
    expect(theirs).toHaveLength(0);
    expect(listStreams()).toHaveLength(1);
  });
});

describe("the guard's own timer", () => {
  it("runs while a stream is open and stops when none is", async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const forget = registerGuardedStream("u1", "s1", () => {}, { clerkId: "user_1", sessionId: "sess_1" });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(vi.getTimerCount()).toBe(1);
    forget();
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the stream routes", () => {
  it("a server's stream and the person's own stream are in the list under their session, and close when it ends", async () => {
    const { GET: SERVER_STREAM } = await import("@/app/api/servers/[id]/stream/route");
    const { GET: ME_STREAM } = await import("@/app/api/me/stream/route");
    const server = await SERVER_STREAM(new NextRequest("http://localhost/api/servers/s1/stream"), { params: Promise.resolve({ id: "s1" }) });
    const me = await ME_STREAM(new NextRequest("http://localhost/api/me/stream"));
    expect(server.status).toBe(200);
    expect(me.status).toBe(200);
    expect(listStreams().map((s) => [s.kind, s.clerkId, s.sessionId, s.browserHash?.length])).toEqual([
      ["server", "user_1", "sess_1", 64],
      ["me", "user_1", "sess_1", 64],
    ]);

    const readers = [server, me].map((response) => response.body!.getReader());
    const finished = readers.map(async (reader) => {
      for (;;) if ((await reader.read()).done) return true;
    });
    clerk.sessions.set("sess_1", { status: "ended" });
    await advance(RECHECK_MS);
    expect(await Promise.all(finished)).toEqual([true, true]);
    expect(listStreams()).toHaveLength(0);
    // the session's end is logged once, with the hash of the browser the streams were opened in
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatch(/^u1:sess_1:[0-9a-f]{64}$/);
  });
});

describe("the list itself", () => {
  it("still caps a person's streams as it did", () => {
    const closed: number[] = [];
    for (let i = 0; i < 7; i++) registerStream("u1", "s1", () => closed.push(i));
    expect(closed).toEqual([0, 1]);
  });
});
