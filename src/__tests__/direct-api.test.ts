// @vitest-environment node
// Direct conversations through the real routes over an in-memory database (fake-direct-db.ts): who may open one, who may read it, which
// ones a person's list holds, and who hears about a message on the user stream. The messages themselves are ciphertext
// (e2ee-direct-api.test.ts).
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeDirectDb } = await import("./fake-direct-db");
  return { db: createFakeDirectDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));

import { GET as LIST, POST as OPEN } from "@/app/api/conversations/route";
import { GET as CONVERSATION } from "@/app/api/conversations/[id]/route";
import { GET as STREAM } from "@/app/api/me/stream/route";
import { publishToUsers } from "@/lib/realtime/direct";

const as = (userId: string | null) => {
  session.userId = userId;
};
const json = (method: string, body: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const url = "http://localhost/api";

async function call(userId: string | null, run: () => Promise<Response>) {
  as(userId);
  const res = await run();
  return { status: res.status, body: await res.json() };
}

const open = (userId: string | null, other: unknown) => call(userId, () => OPEN(new NextRequest(url, json("POST", { userId: other }))));
const list = (userId: string | null) => call(userId, () => LIST());
/** The conversation gets its encrypted group, as when one of the two opens it on a device. */
const bind = (conversationId: string) => void db.directs.push({ conversationId, groupId: `group-${conversationId}` });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.reset();
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", "Carla");
  db.addUser("frida", "Frida");
  // alice, bob and carla share server s1; alice and bob also share s2; frida is in a server of her own
  db.join("alice", "s1");
  db.join("bob", "s1");
  db.join("carla", "s1");
  db.join("alice", "s2");
  db.join("bob", "s2");
  db.join("frida", "s3");
});

describe("opening a conversation", () => {
  it("opens one from a shared server: 201, then 200 with the same conversation", async () => {
    const first = await open("alice", "bob");
    expect(first.status).toBe(201);
    expect(first.body.conversation.other).toEqual({ id: "bob", name: "Bob", avatarId: null });

    const again = await open("alice", "bob");
    expect(again.status).toBe(200);
    expect(again.body.conversation.id).toBe(first.body.conversation.id);
  });

  it("gives two people one conversation, whoever opens it", async () => {
    const fromAlice = await open("alice", "bob");
    const fromBob = await open("bob", "alice");
    expect(fromBob.body.conversation.id).toBe(fromAlice.body.conversation.id);
    expect(db.conversations).toHaveLength(1);
  });

  it("stores the pair in order, the smaller id first", async () => {
    await open("bob", "alice");
    expect(db.conversations[0]).toMatchObject({ userOneId: "alice", userTwoId: "bob" });
  });

  it("refuses a conversation with oneself: 400", async () => {
    const res = await open("alice", "alice");
    expect(res.status).toBe(400);
    expect(db.conversations).toHaveLength(0);
  });

  it("refuses a person with no shared server: 403", async () => {
    const res = await open("frida", "alice");
    expect(res.status).toBe(403);
    expect(db.conversations).toHaveLength(0);
  });

  it("answers a person who does not exist the same way as one with no shared server", async () => {
    const res = await open("alice", "nobody");
    expect(res.status).toBe(403);
    expect(res.body.error).toBe((await open("alice", "frida")).body.error);
  });

  it("refuses an opening that has left the last shared server", async () => {
    db.leave("bob", "s1");
    db.leave("bob", "s2");
    expect((await open("alice", "bob")).status).toBe(403);
  });

  it("needs a signed-in person (401) and a user id (400)", async () => {
    expect((await open(null, "bob")).status).toBe(401);
    expect((await call("alice", () => OPEN(new NextRequest(url, json("POST", {}))))).status).toBe(400);
  });
});

describe("the database's own rules for the pair", () => {
  it("refuses an unordered pair, a pair of one person and a second conversation for the same pair", async () => {
    await expect(db.prisma.conversation.create({ data: { userOneId: "bob", userTwoId: "alice" } })).rejects.toThrow(/Conversation_pair_ordered/);
    await expect(db.prisma.conversation.create({ data: { userOneId: "alice", userTwoId: "alice" } })).rejects.toThrow(/Conversation_pair_ordered/);
    await db.prisma.conversation.create({ data: { userOneId: "alice", userTwoId: "bob" } });
    await expect(db.prisma.conversation.create({ data: { userOneId: "alice", userTwoId: "bob" } })).rejects.toMatchObject({ code: "P2002" });
  });

  it("reads the row of a simultaneous open and answers it", async () => {
    // Both people open at once: the second create meets the unique pair and the route takes the first one's row
    const created = await db.prisma.conversation.create({ data: { userOneId: "alice", userTwoId: "bob" } });
    vi.mocked(db.prisma.conversation.findUnique).mockResolvedValueOnce(null);
    const res = await open("alice", "bob");
    expect(res.status).toBe(200);
    expect(res.body.conversation.id).toBe(created.id);
  });
});

describe("who may read a conversation", () => {
  let id: string;
  beforeEach(async () => {
    id = (await open("alice", "bob")).body.conversation.id;
    bind(id);
  });
  const conversation = (userId: string | null, target = id) => call(userId, () => CONVERSATION(new NextRequest(url), ctx({ id: target })));

  it("answers 404 to a third person, and to an id that does not exist alike", async () => {
    expect(await conversation("carla")).toEqual(await conversation("carla", "no-such-conversation"));
    expect((await conversation("carla")).status).toBe(404);
  });

  it("shows a third person nothing in their own list", async () => {
    expect((await list("carla")).body.conversations).toEqual([]);
  });

  it("lets both participants read, and refuses no one signed in with 401", async () => {
    expect((await conversation("alice")).status).toBe(200);
    expect((await conversation("bob")).status).toBe(200);
    expect((await conversation(null)).status).toBe(401);
  });

  it("says whether the two may write to each other now, and stays readable when they may not", async () => {
    expect((await conversation("alice")).body.conversation.canSend).toBe(true);
    db.leave("bob", "s1");
    db.leave("bob", "s2");
    expect((await conversation("alice")).body.conversation.canSend).toBe(false);
  });

  it("holds no email address in anything it answers", async () => {
    for (const answer of [await list("bob"), await conversation("bob"), await open("bob", "alice")]) expect(JSON.stringify(answer.body)).not.toMatch(/@example\.test|email/);
  });
});

describe("the list of conversations", () => {
  it("holds the ones that have an encrypted group, with no word of what was said and nothing counted", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    // Opened from a member list and never written in: it has no group, and is not listed
    expect((await list("alice")).body.conversations).toEqual([]);
    bind(id);
    const row = { id, last: null, unread: 0, e2eeGroupId: `group-${id}` };
    expect((await list("alice")).body).toEqual({ conversations: [{ ...row, other: { id: "bob", name: "Bob", avatarId: null } }] });
    expect((await list("bob")).body.conversations).toEqual([{ ...row, other: { id: "alice", name: "Alice", avatarId: null } }]);
  });

  it("is empty while the encryption is off", async () => {
    bind((await open("alice", "bob")).body.conversation.id);
    vi.stubEnv("E2EE_ENABLED", "false");
    expect((await list("alice")).body.conversations).toEqual([]);
  });
});

describe("the user stream", () => {
  const decoder = new TextDecoder();
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  const aborts: AbortController[] = [];

  /** Opens a person's stream; resolves to a function that returns the text received so far, after the connect frame. */
  async function listen(userId: string) {
    as(userId);
    const abort = new AbortController();
    aborts.push(abort);
    const res = await STREAM(new NextRequest("http://localhost/api/me/stream", { signal: abort.signal }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    readers.push(reader);
    let received = "";
    const first = await reader.read();
    received += decoder.decode(first.value);
    const pump = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        received += decoder.decode(value);
      }
    })();
    void pump.catch(() => {});
    return () => received;
  }
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

  afterEach(() => {
    for (const abort of aborts.splice(0)) abort.abort();
    readers.length = 0;
  });

  it("needs a signed-in person: 401", async () => {
    as(null);
    expect((await STREAM(new NextRequest("http://localhost/api/me/stream"))).status).toBe(401);
  });

  const stored = (seq = 1) => ({ type: "e2ee.message", groupId: "g1", seq, epoch: 0, ciphertext: "AAAA", createdAt: "2026-12-15T10:00:00.000Z" }) as const;

  it("delivers an event to the people it names and to nobody else", async () => {
    const bob = await listen("bob");
    const alice = await listen("alice");
    const carla = await listen("carla");
    publishToUsers(["alice", "bob"], stored());
    await flush();
    for (const received of [bob(), alice()]) expect(received).toContain("event: e2ee.message");
    expect(carla()).not.toContain("e2ee.message");
  });

  it("stops delivering to a connection that closed", async () => {
    const bob = await listen("bob");
    aborts[0].abort();
    await flush();
    publishToUsers(["bob"], stored());
    await flush();
    expect(bob()).not.toContain("e2ee.message");
    const held = (globalThis as unknown as { thecordUserBus?: Map<string, Set<unknown>> }).thecordUserBus;
    expect(held?.get("bob")?.size ?? 0).toBe(0);
  });

  it("leaves the per-server bus alone", async () => {
    const server = (globalThis as unknown as { thecordRealtimeBus?: Map<string, unknown> }).thecordRealtimeBus;
    const before = server?.size ?? 0;
    await listen("bob");
    publishToUsers(["bob"], stored());
    expect(server?.size ?? 0).toBe(before);
  });
});

describe("a stream nobody reads", () => {
  it("holds a few megabytes at most before it is closed, however large its events are", async () => {
    as("bob");
    const abort = new AbortController();
    const stream = await STREAM(new NextRequest("http://localhost/api/me/stream", { signal: abort.signal }));
    // The largest event there is: a stored message of 64 KiB, in base64
    const ciphertext = "A".repeat(87_382);
    for (let seq = 1; seq <= 300; seq++) publishToUsers(["bob"], { type: "e2ee.message", groupId: "g1", seq, epoch: 0, ciphertext });
    const reader = stream.body!.getReader();
    let held = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      held += value.byteLength;
    }
    expect(held).toBeLessThan(5 * 1024 * 1024);
    abort.abort();
  });
});
