// @vitest-environment node
// Direct messages through the real routes over an in-memory database (fake-direct-db.ts): who may open a conversation,
// who may send in one, who may read it, what is unread, and who hears about a message on the user stream. The scenario
// at the end is the one the card asks to prove: alice opens a conversation with bob from a server they share, bob's
// stream receives her message, carla gets 404, bob's unread clears on reading and a person with no shared server is
// refused.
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
import { GET as UNREAD } from "@/app/api/conversations/unread/route";
import { GET as CONVERSATION } from "@/app/api/conversations/[id]/route";
import { GET as MESSAGES, POST as SEND } from "@/app/api/conversations/[id]/messages/route";
import { PATCH as EDIT, DELETE as REMOVE } from "@/app/api/conversations/[id]/messages/[messageId]/route";
import { POST as READ } from "@/app/api/conversations/[id]/read/route";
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
const send = (userId: string | null, conversationId: string, content: string, extra: Record<string, unknown> = {}) =>
  call(userId, () =>
    SEND(
      new NextRequest(url, json("POST", { clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1, ...extra })),
      ctx({ id: conversationId }),
    ),
  );
const list = (userId: string | null) => call(userId, () => LIST());
const history = (userId: string | null, conversationId: string) => call(userId, () => MESSAGES(new NextRequest(url), ctx({ id: conversationId })));
const read = (userId: string | null, conversationId: string, upTo: unknown) =>
  call(userId, () => READ(new NextRequest(url, json("POST", { upTo })), ctx({ id: conversationId })));

beforeEach(() => {
  vi.clearAllMocks();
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

describe("sending", () => {
  let id: string;
  beforeEach(async () => {
    id = (await open("alice", "bob")).body.conversation.id;
  });

  it("stores the message with its author in the public shape and answers 201", async () => {
    const res = await send("alice", id, "  hello bob  ");
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ content: "hello bob", conversationId: id, author: { id: "alice", name: "Alice" }, editedAt: null });
    expect(db.messages).toHaveLength(1);
  });

  it("is safe to repeat: the same clientId answers the stored message, and another text is 409", async () => {
    const clientId = crypto.randomUUID();
    const first = await send("alice", id, "once", { clientId });
    const second = await send("alice", id, "once", { clientId });
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(db.messages).toHaveLength(1);
    expect((await send("alice", id, "twice", { clientId })).status).toBe(409);
  });

  it("refuses an empty text (400)", async () => {
    expect((await send("alice", id, "   ")).status).toBe(400);
  });

  it("stores the server's time whatever time the body names: four minutes ahead, four behind, ten behind, or none", async () => {
    for (const offset of [4 * 60_000, -4 * 60_000, -10 * 60_000]) {
      const sent = await send("alice", id, `at ${offset}`, { sentAt: new Date(Date.now() + offset).toISOString() });
      expect(sent.status).toBe(201);
      expect(Math.abs(new Date(sent.body.sentAt).getTime() - Date.now())).toBeLessThan(1000);
    }
    const bare = await call("alice", () =>
      SEND(new NextRequest(url, json("POST", { clientId: crypto.randomUUID(), content: "no time", sequence: 1 })), ctx({ id })),
    );
    expect(bare.status).toBe(201);
    expect(Math.abs(new Date(bare.body.sentAt).getTime() - Date.now())).toBeLessThan(1000);
    expect(db.messages.every((m) => Math.abs(m.sentAt.getTime() - Date.now()) < 1000)).toBe(true);
  });

  it("a message sent with a time ahead does not stay below the ones sent after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await send("alice", id, "first", { sequence: 1, sentAt: new Date(Date.now() + 4 * 60_000).toISOString() });
    vi.advanceTimersByTime(1000);
    await send("bob", id, "second", { sequence: 1, sentAt: new Date(Date.now() - 4 * 60_000).toISOString() });
    vi.useRealTimers();
    const all = await history("alice", id);
    expect(all.body.messages.map((m: { content: string }) => m.content)).toEqual(["first", "second"]);
  });

  it("needs a shared server at the moment of sending: 403 once the last one is left, history still readable", async () => {
    await send("alice", id, "before");
    await send("bob", id, "reply");

    db.leave("bob", "s1");
    expect((await send("alice", id, "still there")).status).toBe(201); // s2 is still shared
    db.leave("bob", "s2");

    const refused = await send("alice", id, "now");
    expect(refused.status).toBe(403);
    expect((await send("bob", id, "me too")).status).toBe(403);
    expect(db.messages).toHaveLength(3);

    // Reading stays: the history, the conversation and the list
    expect((await history("alice", id)).body.messages.map((m: { content: string }) => m.content)).toEqual(["before", "reply", "still there"]);
    expect((await history("bob", id)).status).toBe(200);
    expect((await list("alice")).body.conversations).toHaveLength(1);
    const view = await call("alice", () => CONVERSATION(new NextRequest(url), ctx({ id })));
    expect(view.body.conversation).toMatchObject({ id, canSend: false });
  });

  it("starts again once the two share a server", async () => {
    db.leave("bob", "s1");
    db.leave("bob", "s2");
    expect((await send("alice", id, "no")).status).toBe(403);
    db.join("bob", "s1");
    expect((await send("alice", id, "yes")).status).toBe(201);
  });

  it("refuses when the other person's account is gone", async () => {
    db.conversations[0].userTwoId = null;
    expect((await send("alice", id, "hello?")).status).toBe(403);
  });

  it("lists the messages oldest first and pages with before", async () => {
    for (let n = 1; n <= 5; n++) await send(n % 2 ? "alice" : "bob", id, `m${n}`, { sequence: n, sentAt: new Date(Date.now() + n * 1000).toISOString() });
    const all = await history("alice", id);
    expect(all.body.messages.map((m: { content: string }) => m.content)).toEqual(["m1", "m2", "m3", "m4", "m5"]);

    const newest = all.body.messages[3];
    const page = await call("alice", () => MESSAGES(new NextRequest(`${url}?before=${newest.id}&limit=2`), ctx({ id })));
    expect(page.body.messages.map((m: { content: string }) => m.content)).toEqual(["m2", "m3"]);
  });
});

describe("who may read a conversation", () => {
  let id: string;
  let messageId: string;
  beforeEach(async () => {
    id = (await open("alice", "bob")).body.conversation.id;
    messageId = (await send("alice", id, "private")).body.id;
  });

  it("answers 404 to a third person on every route, and to an id that does not exist alike", async () => {
    const missing = "no-such-conversation";
    for (const target of [id, missing]) {
      expect((await call("carla", () => CONVERSATION(new NextRequest(url), ctx({ id: target })))).status).toBe(404);
      expect((await history("carla", target)).status).toBe(404);
      expect((await send("carla", target, "hi")).status).toBe(404);
      expect((await read("carla", target, messageId)).status).toBe(404);
      expect((await call("carla", () => EDIT(new NextRequest(url, json("PATCH", { content: "x" })), ctx({ id: target, messageId })))).status).toBe(404);
      expect((await call("carla", () => REMOVE(new NextRequest(url, { method: "DELETE" }), ctx({ id: target, messageId })))).status).toBe(404);
    }
    expect(db.messages).toHaveLength(1);
    expect(db.messages[0].content).toBe("private");
  });

  it("shows a third person nothing in their own list", async () => {
    expect((await list("carla")).body.conversations).toEqual([]);
  });

  it("lets both participants read, and refuses no one signed in with 401", async () => {
    expect((await history("alice", id)).status).toBe(200);
    expect((await history("bob", id)).status).toBe(200);
    expect((await history(null, id)).status).toBe(401);
  });

  it("lets only the author edit and delete: the other participant gets 403, the message stays", async () => {
    const edit = (userId: string, content: string) =>
      call(userId, () => EDIT(new NextRequest(url, json("PATCH", { content })), ctx({ id, messageId })));
    const remove = (userId: string) => call(userId, () => REMOVE(new NextRequest(url, { method: "DELETE" }), ctx({ id, messageId })));

    expect((await edit("bob", "changed")).status).toBe(403);
    expect((await remove("bob")).status).toBe(403);
    expect(db.messages[0].content).toBe("private");

    const edited = await edit("alice", "changed");
    expect(edited.status).toBe(200);
    expect(edited.body.message).toMatchObject({ content: "changed" });
    expect(edited.body.message.editedAt).not.toBeNull();

    expect((await remove("alice")).status).toBe(200);
    expect(db.messages).toHaveLength(0);
    expect((await remove("alice")).status).toBe(404);
  });

  it("holds no email address in anything it answers", async () => {
    const answers = [
      await list("bob"),
      await history("bob", id),
      await call("bob", () => CONVERSATION(new NextRequest(url), ctx({ id }))),
      await open("bob", "alice"),
      await send("bob", id, "hi"),
    ];
    for (const answer of answers) expect(JSON.stringify(answer.body)).not.toMatch(/@example\.test|email/);
  });
});

describe("unread and read", () => {
  let id: string;
  beforeEach(async () => {
    id = (await open("alice", "bob")).body.conversation.id;
  });

  it("counts a message for the person who did not write it, never for its author", async () => {
    await send("alice", id, "one");
    await send("alice", id, "two");
    expect((await list("bob")).body).toMatchObject({ unreadTotal: 2, conversations: [{ id, unread: 2 }] });
    expect((await list("alice")).body).toMatchObject({ unreadTotal: 0, conversations: [{ id, unread: 0 }] });
    expect((await call("bob", () => UNREAD())).body).toEqual({ total: 2 });
  });

  it("sums the total over conversations", async () => {
    const other = (await open("carla", "bob")).body.conversation.id;
    await send("alice", id, "from alice");
    await send("carla", other, "from carla");
    expect((await call("bob", () => UNREAD())).body.total).toBe(2);
    expect((await list("bob")).body.conversations).toHaveLength(2);
  });

  it("clears on reading up to a message, and counts only what came after", async () => {
    const first = await send("alice", id, "one");
    await send("alice", id, "two");
    const reading = await read("bob", id, first.body.id);
    expect(reading.status).toBe(200);
    expect((await list("bob")).body.conversations[0].unread).toBe(1);

    const newest = (await history("bob", id)).body.messages.at(-1);
    await read("bob", id, newest.id);
    expect((await list("bob")).body).toMatchObject({ unreadTotal: 0 });

    await send("alice", id, "three");
    expect((await call("bob", () => UNREAD())).body.total).toBe(1);
  });

  it("moves the marker forward only", async () => {
    const first = (await send("alice", id, "one")).body;
    const second = (await send("alice", id, "two")).body;
    const forward = await read("bob", id, second.id);
    const backward = await read("bob", id, first.id);
    expect(backward.body.lastReadAt).toBe(forward.body.lastReadAt);
  });

  it("answers 200 to two marks of the same conversation made at once, and keeps the later one", async () => {
    const first = (await send("alice", id, "one")).body;
    const second = (await send("alice", id, "two")).body;

    // Neither finds a marker: this is the first time bob reads the conversation
    const both = await Promise.all([read("bob", id, first.id), read("bob", id, second.id)]);

    expect(both.map((res) => res.status)).toEqual([200, 200]);
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0].lastReadAt.toISOString()).toBe(second.createdAt);
  });

  it("keeps each person's marker to themselves", async () => {
    const sent = await send("alice", id, "hi");
    await send("bob", id, "hello");
    await read("alice", id, sent.body.id);
    expect(db.reads).toHaveLength(1);
    expect((await list("bob")).body.conversations[0].unread).toBe(1);
  });

  it("answers 404 for a message of another conversation and 400 for no message id", async () => {
    const other = (await open("alice", "carla")).body.conversation.id;
    const elsewhere = (await send("alice", other, "elsewhere")).body.id;
    expect((await read("bob", id, elsewhere)).status).toBe(404);
    expect((await read("bob", id, undefined)).status).toBe(400);
  });

  it("lists the conversation with the newest message first and the start of its text", async () => {
    const carla = (await open("alice", "carla")).body.conversation.id;
    vi.useFakeTimers({ toFake: ["Date"] });
    await send("alice", id, "older");
    vi.advanceTimersByTime(60_000);
    await send("alice", carla, "newer\n  with   a second line");
    vi.useRealTimers();
    const rows = (await list("alice")).body.conversations;
    expect(rows.map((r: { id: string }) => r.id)).toEqual([carla, id]);
    expect(rows[0]).toMatchObject({ other: { id: "carla", name: "Carla" }, last: { excerpt: "newer with a second line", authorId: "alice" } });
  });

  it("leaves out a conversation that holds no message", async () => {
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

  it("delivers a message to its two participants and to nobody else", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    const bob = await listen("bob");
    const alice = await listen("alice");
    const carla = await listen("carla");

    await send("alice", id, "psst");
    await flush();

    for (const received of [bob(), alice()]) {
      expect(received).toContain("event: dm.created");
      expect(received).toContain('"content":"psst"');
      expect(received).toContain('"author":{"id":"alice","name":"Alice","avatarId":null}');
    }
    expect(carla()).not.toContain("dm.created");
    expect(carla()).not.toContain("psst");
  });

  it("carries the public shape and no email address", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    const bob = await listen("bob");
    await send("alice", id, "hello");
    await flush();
    expect(bob()).not.toMatch(/example\.test|email/);
  });

  it("delivers an edit and a delete to the two, and nothing to a third person", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    const messageId = (await send("alice", id, "first")).body.id;
    const bob = await listen("bob");
    const carla = await listen("carla");

    await call("alice", () => EDIT(new NextRequest(url, json("PATCH", { content: "second" })), ctx({ id, messageId })));
    await call("alice", () => REMOVE(new NextRequest(url, { method: "DELETE" }), ctx({ id, messageId })));
    await flush();

    expect(bob()).toContain("event: dm.updated");
    expect(bob()).toContain("event: dm.deleted");
    expect(carla()).not.toContain("event: dm");
  });

  it("tells only the reader about a read, so the other person learns nothing", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    const sent = await send("alice", id, "hi");
    const bobPhone = await listen("bob");
    const bobLaptop = await listen("bob");
    const alice = await listen("alice");

    await read("bob", id, sent.body.id);
    await flush();

    expect(bobPhone()).toContain("event: dm.read");
    expect(bobLaptop()).toContain("event: dm.read");
    expect(alice()).not.toContain("dm.read");
  });

  it("stops delivering to a connection that closed", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    const bob = await listen("bob");
    aborts[0].abort();
    await flush();
    await send("alice", id, "after");
    await flush();
    expect(bob()).not.toContain("after");
    const held = (globalThis as unknown as { thecordUserBus?: Map<string, Set<unknown>> }).thecordUserBus;
    expect(held?.get("bob")?.size ?? 0).toBe(0);
  });

  it("leaves the per-server bus alone", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    const server = (globalThis as unknown as { thecordRealtimeBus?: Map<string, unknown> }).thecordRealtimeBus;
    const before = server?.size ?? 0;
    await listen("bob");
    await send("alice", id, "x");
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

describe("the card's scenario", () => {
  it("alice opens from a shared server, bob's stream receives her message, carla gets 404, bob's unread clears, frida is refused", async () => {
    const decoder = new TextDecoder();
    as("bob");
    const abort = new AbortController();
    const stream = await STREAM(new NextRequest("http://localhost/api/me/stream", { signal: abort.signal }));
    const reader = stream.body!.getReader();
    await reader.read(); // the connect frame

    const opened = await open("alice", "bob");
    expect(opened.status).toBe(201);
    const id = opened.body.conversation.id;

    const sent = await send("alice", id, "Hej Bob, har du sett utkastet?");
    expect(sent.status).toBe(201);

    const frame = decoder.decode((await reader.read()).value);
    expect(frame).toContain("event: dm.created");
    expect(frame).toContain("Hej Bob, har du sett utkastet?");

    expect((await history("carla", id)).status).toBe(404);
    expect((await call("carla", () => CONVERSATION(new NextRequest(url), ctx({ id })))).status).toBe(404);

    expect((await call("bob", () => UNREAD())).body.total).toBe(1);
    await read("bob", id, sent.body.id);
    expect((await call("bob", () => UNREAD())).body.total).toBe(0);

    expect((await open("frida", "alice")).status).toBe(403);
    abort.abort();
  });
});
