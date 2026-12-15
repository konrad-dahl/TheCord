// @vitest-environment node
// Replies, reactions and the edited mark through the real routes over an in-memory database (fake-social-db.ts), with
// the real rbac.ts under them: who may reply and react, what a reply may point at, what happens to a reply when the
// original goes, the emoji rules, uniqueness and the toggle, the public shape of the events, and editedAt.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { GET as LIST, POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { PATCH as EDIT, DELETE as REMOVE } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { POST as REACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/route";
import { DELETE as UNREACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/[emoji]/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const as = (userId: string | null) => {
  session.userId = userId;
};
const body = (method: string, payload?: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
});

let events: RealtimeEvent[] = [];
let stop: () => void = () => {};

async function send(userId: string, content: string, extra: Record<string, unknown> = {}, channelId = "c1") {
  as(userId);
  const res = await SEND(
    new NextRequest("http://localhost/api", body("POST", { clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1, ...extra })),
    ctx({ id: "s1", channelId }),
  );
  return { status: res.status, body: await res.json() };
}

async function list(userId: string, channelId = "c1") {
  as(userId);
  const res = await LIST(new NextRequest("http://localhost/api"), ctx({ id: "s1", channelId }));
  return { status: res.status, messages: (await res.json()).messages as Record<string, any>[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function react(userId: string, messageId: string, emoji: unknown, channelId = "c1") {
  as(userId);
  const res = await REACT(new NextRequest("http://localhost/api", body("POST", { emoji })), ctx({ id: "s1", channelId, messageId }));
  return { status: res.status, body: await res.json() };
}

async function unreact(userId: string, messageId: string, emoji: string, channelId = "c1") {
  as(userId);
  const res = await UNREACT(new NextRequest("http://localhost/api", body("DELETE")), ctx({ id: "s1", channelId, messageId, emoji }));
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", "Carla");
  db.addUser("dmitri", null);
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.addChannel("c2", "s1");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s1", "GUEST");
  db.join("carla", "s1", "MODERATOR");
  db.join("dmitri", "s1", "GUEST");
  events = [];
  stop();
  stop = subscribe("s1", (event) => events.push(event));
  as(null);
});

describe("replying", () => {
  it("stores a reply to a message of the same channel and answers with the quote", async () => {
    const original = db.post("c1", "alice", "Where do we meet, <@bob>?");
    const { status, body: reply } = await send("bob", "At nine", { replyToId: original.id });
    expect(status).toBe(201);
    expect(reply.replyToId).toBe(original.id);
    expect(reply.replyToDeleted).toBe(false);
    expect(reply.replyTo).toEqual({ id: original.id, excerpt: "Where do we meet, <@bob>?", author: { id: "alice", name: "Alice", avatarId: null } });
  });

  it("refuses a reply to a message in another channel (400) and stores nothing", async () => {
    const elsewhere = db.post("c2", "alice", "Over here");
    const before = db.messages.length;
    const { status, body: answer } = await send("bob", "Replying across channels", { replyToId: elsewhere.id });
    expect(status).toBe(400);
    expect(answer.error).toBe("You can only reply to a message in the same channel");
    expect(db.messages).toHaveLength(before);
    expect(events).toEqual([]);
  });

  it("refuses a reply to a message that does not exist", async () => {
    const { status } = await send("bob", "To nobody", { replyToId: "msg-missing" });
    expect(status).toBe(400);
  });

  it("refuses a reply to a message of a channel in another server", async () => {
    db.addServer("s2", "carla");
    db.addChannel("c9", "s2");
    const foreign = db.post("c9", "carla", "In another server");
    const { status } = await send("bob", "Hello", { replyToId: foreign.id });
    expect(status).toBe(400);
  });

  it("lists a reply with its quote, and a message that answers nothing with none", async () => {
    const original = db.post("c1", "alice", "Question");
    await send("bob", "Answer", { replyToId: original.id });
    const { messages } = await list("alice");
    const reply = messages.find((m) => m.content === "Answer")!;
    expect(reply.replyTo).toMatchObject({ id: original.id, excerpt: "Question" });
    expect(messages.find((m) => m.content === "Question")!.replyTo).toBeNull();
  });

  it("publishes message.created with the quote and the public shape of both authors", async () => {
    const original = db.post("c1", "alice", "Question");
    await send("bob", "Answer", { replyToId: original.id });
    const created = events.find((e) => e.type === "message.created")!;
    expect(created).toMatchObject({ message: { replyToId: original.id, replyTo: { author: { id: "alice", name: "Alice", avatarId: null } } } });
    expect(JSON.stringify(events)).not.toContain("example.test");
  });

  it("cuts a long original to one short line and never through a mention token", async () => {
    const long = db.post("c1", "alice", `${"word ".repeat(25)}<@bob> and more words after the mention`);
    const { body: reply } = await send("bob", "ok", { replyToId: long.id });
    expect(reply.replyTo.excerpt.length).toBeLessThanOrEqual(141);
    expect(reply.replyTo.excerpt.endsWith("…")).toBe(true);
    expect(reply.replyTo.excerpt).not.toMatch(/<@[^>]*$/);
    const broken = db.post("c1", "alice", `${"x".repeat(135)}<@bob-long-token-id> tail`);
    const { body: second } = await send("bob", "ok", { replyToId: broken.id });
    expect(second.replyTo.excerpt).not.toContain("<@");
  });

  it("keeps sending idempotent for a reply", async () => {
    const original = db.post("c1", "alice", "Question");
    const clientId = crypto.randomUUID();
    const payload = { clientId, content: "Answer", sentAt: new Date().toISOString(), sequence: 1, replyToId: original.id };
    as("bob");
    const first = await SEND(new NextRequest("http://localhost/api", body("POST", payload)), ctx({ id: "s1", channelId: "c1" }));
    const again = await SEND(new NextRequest("http://localhost/api", body("POST", payload)), ctx({ id: "s1", channelId: "c1" }));
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(db.messages.filter((m) => m.clientId === clientId)).toHaveLength(1);
    const other = await SEND(new NextRequest("http://localhost/api", body("POST", { ...payload, replyToId: null })), ctx({ id: "s1", channelId: "c1" }));
    expect(other.status).toBe(409);
  });
});

describe("a deleted original", () => {
  it("leaves the reply in place with no link and the mark that says its original was deleted", async () => {
    const original = db.post("c1", "bob", "I will be gone");
    const { body: reply } = await send("alice", "Replying", { replyToId: original.id });
    as("bob");
    const res = await REMOVE(new NextRequest("http://localhost/api", body("DELETE")), ctx({ id: "s1", channelId: "c1", messageId: original.id }));
    expect(res.status).toBe(200);

    const stored = db.messages.find((m) => m.id === reply.id)!;
    expect(stored.replyToId).toBeNull();
    expect(stored.replyToDeleted).toBe(true);

    const { messages } = await list("alice");
    const shown = messages.find((m) => m.id === reply.id)!;
    expect(shown).toMatchObject({ replyToId: null, replyTo: null, replyToDeleted: true });
  });

  it("does not mark the replies of a message that was not deleted", async () => {
    const kept = db.post("c1", "bob", "Stays");
    const gone = db.post("c1", "bob", "Goes");
    await send("alice", "To the first", { replyToId: kept.id });
    as("bob");
    await REMOVE(new NextRequest("http://localhost/api", body("DELETE")), ctx({ id: "s1", channelId: "c1", messageId: gone.id }));
    const { messages } = await list("alice");
    expect(messages.find((m) => m.content === "To the first")).toMatchObject({ replyToId: kept.id, replyToDeleted: false });
  });

  it("takes the reactions of the deleted message with it", async () => {
    const original = db.post("c1", "bob", "Goes");
    await react("alice", original.id, "👍");
    as("bob");
    await REMOVE(new NextRequest("http://localhost/api", body("DELETE")), ctx({ id: "s1", channelId: "c1", messageId: original.id }));
    expect(db.reactions).toHaveLength(0);
  });
});

describe("reacting", () => {
  it("adds a reaction (201), publishes reaction.added and lists it with count and names", async () => {
    const message = db.post("c1", "alice", "Hello");
    const { status, body: answer } = await react("bob", message.id, "👍");
    expect(status).toBe(201);
    expect(answer).toEqual({ messageId: message.id, emoji: "👍", added: true });
    expect(events).toEqual([{ type: "reaction.added", messageId: message.id, channelId: "c1", emoji: "👍", user: { id: "bob", name: "Bob", avatarId: null }, audience: null }]);

    const { messages } = await list("alice");
    expect(messages[0].reactions).toEqual([{ emoji: "👍", count: 1, users: [{ id: "bob", name: "Bob", avatarId: null }] }]);
  });

  it("counts two people on one emoji and lists both by name, in the order they reacted", async () => {
    const message = db.post("c1", "alice", "Hello");
    await react("bob", message.id, "🎉");
    await react("carla", message.id, "🎉");
    await react("carla", message.id, "👀");
    const { messages } = await list("bob");
    expect(messages[0].reactions).toEqual([
      { emoji: "🎉", count: 2, users: [{ id: "bob", name: "Bob", avatarId: null }, { id: "carla", name: "Carla", avatarId: null }] },
      { emoji: "👀", count: 1, users: [{ id: "carla", name: "Carla", avatarId: null }] },
    ]);
  });

  it("answers a person with no name by the part of their address before the @", async () => {
    const message = db.post("c1", "alice", "Hello");
    await react("dmitri", message.id, "👍");
    const { messages } = await list("alice");
    expect(messages[0].reactions[0].users).toEqual([{ id: "dmitri", name: "dmitri", avatarId: null }]);
  });

  it("is unique per message, person and emoji: the same reaction twice is one row, one event, and 200 the second time", async () => {
    const message = db.post("c1", "alice", "Hello");
    expect((await react("bob", message.id, "👍")).status).toBe(201);
    const again = await react("bob", message.id, "👍");
    expect(again.status).toBe(200);
    expect(again.body.added).toBe(false);
    expect(db.reactions).toHaveLength(1);
    expect(events.filter((e) => e.type === "reaction.added")).toHaveLength(1);
  });

  it("takes the same emoji typed with and without the variation selector as one", async () => {
    const message = db.post("c1", "alice", "Hello");
    await react("bob", message.id, "❤");
    const again = await react("bob", message.id, "❤️");
    expect(again.body.added).toBe(false);
    expect(db.reactions.map((r) => r.emoji)).toEqual(["❤️"]);
  });

  it("toggles: a reaction taken back is gone, with reaction.removed, and can be added again", async () => {
    const message = db.post("c1", "alice", "Hello");
    await react("bob", message.id, "👍");
    const removed = await unreact("bob", message.id, "👍");
    expect(removed).toEqual({ status: 200, body: { messageId: message.id, emoji: "👍", removed: true } });
    expect(db.reactions).toHaveLength(0);
    expect(events.at(-1)).toEqual({ type: "reaction.removed", messageId: message.id, channelId: "c1", emoji: "👍", user: { id: "bob", name: "Bob", avatarId: null }, audience: null });
    expect((await react("bob", message.id, "👍")).status).toBe(201);
  });

  it("removes only the caller's own reaction, never another person's", async () => {
    const message = db.post("c1", "alice", "Hello");
    await react("bob", message.id, "👍");
    const other = await unreact("carla", message.id, "👍");
    expect(other.body.removed).toBe(false);
    expect(db.reactions).toHaveLength(1);
    expect(events.filter((e) => e.type === "reaction.removed")).toEqual([]);
  });

  it("takes the emoji of the address when it is still encoded", async () => {
    const message = db.post("c1", "alice", "Hello");
    await react("bob", message.id, "👍🏽");
    const removed = await unreact("bob", message.id, encodeURIComponent("👍🏽"));
    expect(removed.body.removed).toBe(true);
  });

  it("allows skin tones and joined sequences", async () => {
    const message = db.post("c1", "alice", "Hello");
    for (const emoji of ["👍🏽", "👩‍💻", "🏳️‍🌈", "🇸🇪"]) expect((await react("bob", message.id, emoji)).status).toBe(201);
  });

  it.each([
    ["a word", "hello"],
    ["two emoji", "👍👍"],
    ["an HTML string", "<img src=x onerror=alert(1)>"],
    ["an empty string", ""],
    ["a number", 5],
    ["nothing", undefined],
  ])("refuses %s as a reaction (400) and stores nothing", async (_what, emoji) => {
    const message = db.post("c1", "alice", "Hello");
    const { status, body: answer } = await react("bob", message.id, emoji);
    expect(status).toBe(400);
    expect(answer.error).toBe("A reaction must be a single emoji");
    expect(db.reactions).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it("refuses an unreadable body with 400", async () => {
    const message = db.post("c1", "alice", "Hello");
    as("bob");
    const res = await REACT(new NextRequest("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: "not json" }), ctx({ id: "s1", channelId: "c1", messageId: message.id }));
    expect(res.status).toBe(400);
  });

  it("holds at most twenty different emoji on a message, yet lets more people use one already there", async () => {
    const message = db.post("c1", "alice", "Hello");
    const set = ["😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "🙃", "😉", "😊", "😇", "🥰", "😍", "🤩", "😘", "😋", "😛", "😜"];
    for (const emoji of set) expect((await react("bob", message.id, emoji)).status).toBe(201);
    const twenty = await react("bob", message.id, "🤪");
    expect(twenty.status).toBe(400);
    expect(twenty.body.error).toBe("A message holds at most 20 different reactions");
    expect((await react("carla", message.id, "😀")).status).toBe(201);
    expect(db.reactions).toHaveLength(21);
  });

  it("answers 404 for a message that is not in this channel, and 404 when it is not there at all", async () => {
    const elsewhere = db.post("c2", "alice", "In the other channel");
    expect((await react("bob", elsewhere.id, "👍", "c1")).status).toBe(404);
    expect((await react("bob", "msg-missing", "👍")).status).toBe(404);
    expect((await unreact("bob", elsewhere.id, "👍", "c1")).status).toBe(404);
  });

  it("answers 401 with no session and 403 to a person outside the server", async () => {
    const message = db.post("c1", "alice", "Hello");
    expect((await react(null as unknown as string, message.id, "👍")).status).toBe(401);
    db.addUser("outsider", "Outsider");
    expect((await react("outsider", message.id, "👍")).status).toBe(403);
    expect((await unreact("outsider", message.id, "👍")).status).toBe(403);
  });
});

describe("who may reply and react: the rule for posting", () => {
  beforeEach(() => {
    db.servers[0].isRestricted = true;
  });

  it("refuses a guest of a restricted server a reply, with 403, and stores nothing", async () => {
    const original = db.post("c1", "alice", "Question");
    const before = db.messages.length;
    const { status, body: answer } = await send("bob", "A reply", { replyToId: original.id });
    expect(status).toBe(403);
    expect(answer.error).toBe("You do not have permission to post in this server");
    expect(db.messages).toHaveLength(before);
  });

  it("refuses a guest of a restricted server a reaction, with 403, and stores and publishes nothing", async () => {
    const message = db.post("c1", "alice", "Hello");
    const { status } = await react("bob", message.id, "👍");
    expect(status).toBe(403);
    expect(db.reactions).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it("lets the owner and a moderator of a restricted server reply and react", async () => {
    const message = db.post("c1", "alice", "Hello");
    expect((await send("carla", "Moderator reply", { replyToId: message.id })).status).toBe(201);
    expect((await react("carla", message.id, "👍")).status).toBe(201);
    expect((await react("alice", message.id, "🎉")).status).toBe(201);
  });

  it("lets a guest take back their own reaction even when the server has become read only for guests", async () => {
    db.servers[0].isRestricted = false;
    const message = db.post("c1", "alice", "Hello");
    await react("bob", message.id, "👍");
    db.servers[0].isRestricted = true;
    expect((await react("bob", message.id, "🎉")).status).toBe(403);
    const removed = await unreact("bob", message.id, "👍");
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    expect(db.reactions).toHaveLength(0);
  });

  it("lets guests reply and react in a server that is not restricted", async () => {
    db.servers[0].isRestricted = false;
    const message = db.post("c1", "alice", "Hello");
    expect((await send("bob", "A reply", { replyToId: message.id })).status).toBe(201);
    expect((await react("bob", message.id, "👍")).status).toBe(201);
  });
});

describe("the events' public shape", () => {
  it("carries ids and display names and no email address, whatever the user row holds", async () => {
    const message = db.post("c1", "alice", "Hello");
    await react("bob", message.id, "👍");
    await unreact("bob", message.id, "👍");
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(["audience", "channelId", "emoji", "messageId", "type", "user"]);
      expect(Object.keys((event as { user: object }).user).sort()).toEqual(["avatarId", "id", "name"]);
    }
    expect(JSON.stringify(events)).not.toMatch(/example\.test|@/);
  });

  it("keeps the reactions of a message in the message events public too", async () => {
    const message = db.post("c1", "alice", "Hello");
    await react("bob", message.id, "👍");
    events = [];
    as("alice");
    await EDIT(new NextRequest("http://localhost/api", body("PATCH", { content: "Hello again" })), ctx({ id: "s1", channelId: "c1", messageId: message.id }));
    const updated = events.find((e) => e.type === "message.updated")!;
    expect(updated).toMatchObject({ message: { reactions: [{ emoji: "👍", count: 1, users: [{ id: "bob", name: "Bob", avatarId: null }] }] } });
    expect(JSON.stringify(events)).not.toContain("example.test");
  });
});

describe("the edited mark", () => {
  it("is empty on a message that was never edited", async () => {
    db.post("c1", "alice", "Hello");
    expect((await list("bob")).messages[0].editedAt).toBeNull();
  });

  it("is set by PATCH, answered, stored and carried by message.updated", async () => {
    const message = db.post("c1", "alice", "Hello");
    const before = Date.now();
    as("alice");
    const res = await EDIT(new NextRequest("http://localhost/api", body("PATCH", { content: "Hello, edited" })), ctx({ id: "s1", channelId: "c1", messageId: message.id }));
    expect(res.status).toBe(200);
    const { message: answer } = await res.json();
    expect(answer.content).toBe("Hello, edited");
    expect(new Date(answer.editedAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(db.messages[0].editedAt).toBeInstanceOf(Date);
    expect(events.find((e) => e.type === "message.updated")).toMatchObject({ message: { editedAt: answer.editedAt } });
    expect((await list("bob")).messages[0].editedAt).toBe(answer.editedAt);
  });

  it("is not set when the edit is refused", async () => {
    const message = db.post("c1", "alice", "Hello");
    as("bob");
    const res = await EDIT(new NextRequest("http://localhost/api", body("PATCH", { content: "Not mine" })), ctx({ id: "s1", channelId: "c1", messageId: message.id }));
    expect(res.status).toBe(403);
    expect(db.messages[0].editedAt).toBeNull();
  });

  it("keeps the quote of a reply when the reply is edited", async () => {
    const original = db.post("c1", "alice", "Question");
    const { body: reply } = await send("bob", "Answer", { replyToId: original.id });
    as("bob");
    const res = await EDIT(new NextRequest("http://localhost/api", body("PATCH", { content: "Better answer" })), ctx({ id: "s1", channelId: "c1", messageId: reply.id }));
    expect((await res.json()).message).toMatchObject({ replyToId: original.id, replyTo: { excerpt: "Question" } });
  });
});
