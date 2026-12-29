// @vitest-environment node
// Unread and mentions through the real routes over an in-memory database (fake-chat-db.ts): what a message is for the
// people who did not write it, what a mention does, how a read moves the marker, and who hears about a read. The
// scenario at the end is the one the card asks to prove: bob mentions alice, alice reads, a second stream of alice
// clears and bob's stream hears nothing.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publish } from "@/lib/realtime/bus";

// The mocks below are hoisted above the imports, so what they read is made in the same hoisted step.
const { db, session } = await vi.hoisted(async () => {
  const { createFakeChatDb } = await import("./fake-chat-db");
  return { db: createFakeChatDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/rbac", () => ({
  getServerMember: async (userId: string, serverId: string) =>
    db.members.find((m) => m.userId === userId && m.serverId === serverId) ?? null,
  canPost: async () => true,
}));

import { GET as UNREAD } from "@/app/api/servers/[id]/unread/route";
import { POST as READ } from "@/app/api/servers/[id]/channels/[channelId]/read/route";
import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";

const as = (userId: string | null) => {
  session.userId = userId;
};
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

async function unreadOf(userId: string, serverId = "s1") {
  as(userId);
  const res = await UNREAD(new NextRequest("http://localhost/api"), ctx({ id: serverId }));
  return { status: res.status, body: await res.json() };
}

async function send(userId: string, content: string, channelId = "c1") {
  as(userId);
  const res = await SEND(
    new NextRequest("http://localhost/api", json({ clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1 })),
    ctx({ id: "s1", channelId }),
  );
  return { status: res.status, body: await res.json() };
}

async function read(userId: string, upTo: unknown, channelId = "c1", serverId = "s1") {
  as(userId);
  const res = await READ(new NextRequest("http://localhost/api", json({ upTo })), ctx({ id: serverId, channelId }));
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.users.length = db.members.length = db.channels.length = db.messages.length = db.reads.length = 0;
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", "Carla");
  db.addChannel("c1", "s1", "general");
  db.addChannel("c2", "s1", "critique");
  db.join("alice", "s1");
  db.join("bob", "s1");
});

describe("what is unread", () => {
  it("is nothing in a server nobody has written in", async () => {
    expect((await unreadOf("alice")).body).toEqual({
      channels: { c1: { unread: false, mentions: 0 }, c2: { unread: false, mentions: 0 } },
    });
  });

  it("marks a channel unread for everyone but the author, who never has their own message unread", async () => {
    await send("bob", "hello");
    expect((await unreadOf("alice")).body.channels).toEqual({
      c1: { unread: true, mentions: 0 },
      c2: { unread: false, mentions: 0 },
    });
    expect((await unreadOf("bob")).body.channels.c1).toEqual({ unread: false, mentions: 0 });
  });

  it("does not show the history of a server as unread to someone who joins", async () => {
    const bob = db.members.find((m) => m.userId === "bob")!;
    db.post("c1", bob.id, "from before carla joined", ["alice"]);
    db.post("c1", bob.id, "and another");
    db.join("carla", "s1");
    expect((await unreadOf("carla")).body.channels.c1).toEqual({ unread: false, mentions: 0 });

    await send("bob", "after carla joined");
    expect((await unreadOf("carla")).body.channels.c1).toEqual({ unread: true, mentions: 0 });
  });

  it("starts a channel made after the membership at the membership's day, so its messages are unread", async () => {
    db.addChannel("c3", "s1", "assets");
    const bob = db.members.find((m) => m.userId === "bob")!;
    db.post("c3", bob.id, "first in the new channel");
    expect((await unreadOf("alice")).body.channels.c3.unread).toBe(true);
  });

  it("counts a message whose author is gone as someone else's", async () => {
    db.post("c1", null, "left behind by a deleted account");
    expect((await unreadOf("alice")).body.channels.c1.unread).toBe(true);
  });

  it("answers 403 to someone outside the server, and 401 to nobody", async () => {
    db.users.push({ id: "dmitri", name: "Dmitri", email: "d@example.test" });
    expect((await unreadOf("dmitri")).status).toBe(403);
    expect((await (async () => (as(null), UNREAD(new NextRequest("http://localhost/api"), ctx({ id: "s1" }))))()).status).toBe(401);
  });
});

describe("mentions", () => {
  it("stores a mention of a member as a row and keeps its token in the text", async () => {
    const { status, body } = await send("bob", "look <@alice>");
    expect(status).toBe(201);
    expect(body.content).toBe("look <@alice>");
    expect(db.prisma.message.create.mock.calls[0][0].data.mentions).toEqual({ create: [{ userId: "alice" }] });
    expect((await unreadOf("alice")).body.channels.c1).toEqual({ unread: true, mentions: 1 });
  });

  it("counts each message once however often it names the same person, and counts several messages", async () => {
    await send("bob", "<@alice> <@alice>");
    await send("bob", "again <@alice>");
    await send("bob", "no mention");
    expect((await unreadOf("alice")).body.channels.c1).toEqual({ unread: true, mentions: 2 });
  });

  it("leaves a mention of someone who is not a member of the server as plain text, with no row", async () => {
    // carla exists but is not in s1; the id "ghost" belongs to nobody
    const { body } = await send("bob", "hi <@carla> and <@ghost>");
    expect(body.content).toBe("hi @carla and @ghost");
    expect(db.prisma.message.create.mock.calls[0][0].data.mentions).toBeUndefined();
    expect((await unreadOf("alice")).body.channels.c1.mentions).toBe(0);
  });

  it("earns no row for a mention of yourself", async () => {
    const { body } = await send("bob", "note to <@bob>");
    expect(body.content).toBe("note to <@bob>");
    expect(db.prisma.message.create.mock.calls[0][0].data.mentions).toBeUndefined();
  });

  it("counts only the mentions of the person asking", async () => {
    await send("bob", "<@alice> hello");
    expect((await unreadOf("bob")).body.channels.c1.mentions).toBe(0);
  });
});

describe("POST .../read", () => {
  it("moves the marker to the createdAt of the message and clears what is behind it", async () => {
    const first = (await send("bob", "one <@alice>")).body;
    const second = (await send("bob", "two <@alice>")).body;

    const res = await read("alice", first.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ channelId: "c1", lastReadAt: first.createdAt });
    // The second message is still unread, with its mention
    expect((await unreadOf("alice")).body.channels.c1).toEqual({ unread: true, mentions: 1 });

    await read("alice", second.id);
    expect((await unreadOf("alice")).body.channels.c1).toEqual({ unread: false, mentions: 0 });
  });

  it("never moves the marker backward", async () => {
    const first = (await send("bob", "one")).body;
    const second = (await send("bob", "two")).body;

    await read("alice", second.id);
    const again = await read("alice", first.id);

    expect(again.status).toBe(200);
    expect(again.body.lastReadAt).toBe(second.createdAt);
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0].lastReadAt.toISOString()).toBe(second.createdAt);
    expect((await unreadOf("alice")).body.channels.c1.unread).toBe(false);
  });

  it("answers 200 to two marks of the same channel made at once, and keeps the later one", async () => {
    const first = (await send("bob", "one")).body;
    const second = (await send("bob", "two")).body;

    // Neither finds a marker: this is the first time alice reads the channel
    const both = await Promise.all([read("alice", first.id), read("alice", second.id)]);

    expect(both.map((res) => res.status)).toEqual([200, 200]);
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0].lastReadAt.toISOString()).toBe(second.createdAt);
  });

  it("keeps a marker per member and per channel", async () => {
    const a = (await send("bob", "in general")).body;
    await send("bob", "in critique", "c2");
    await read("alice", a.id);
    expect(db.reads.map((r) => [r.memberId, r.channelId])).toEqual([["member-alice-s1", "c1"]]);
    expect((await unreadOf("alice")).body.channels).toEqual({
      c1: { unread: false, mentions: 0 },
      c2: { unread: true, mentions: 0 },
    });
    expect((await unreadOf("bob")).body.channels.c1.unread).toBe(false);
  });

  it("refuses a message that is not in the channel, a missing body and a stranger", async () => {
    const inOther = (await send("bob", "in critique", "c2")).body;
    expect((await read("alice", inOther.id, "c1")).status).toBe(404);
    expect((await read("alice", "no-such-message")).status).toBe(404);
    expect((await read("alice", undefined)).status).toBe(400);
    expect((await read("alice", 7)).status).toBe(400);
    expect((await read("alice", inOther.id, "nope")).status).toBe(404);
    db.users.push({ id: "dmitri", name: "Dmitri", email: "d@example.test" });
    expect((await read("dmitri", inOther.id, "c2")).status).toBe(403);
    expect(db.reads).toHaveLength(0);
  });
});

describe("channel.read on the stream", () => {
  const decoder = new TextDecoder();

  /** Open the server's stream as one person; the first bytes are read, so the subscription is in place. */
  async function openStream(userId: string) {
    as(userId);
    const abort = new AbortController();
    const response = await STREAM(new NextRequest("http://localhost/api/servers/s1/stream", { signal: abort.signal }), ctx({ id: "s1" }));
    const reader = response.body!.getReader();
    await reader.read();
    const next = async () => decoder.decode((await reader.read()).value);
    return { abort, next };
  }

  it("proves the flow: bob mentions alice, alice reads, her second stream clears and bob's stream hears nothing", async () => {
    const aliceLaptop = await openStream("alice");
    const alicePhone = await openStream("alice");
    const bobStream = await openStream("bob");

    const sent = (await send("bob", "ping <@alice>")).body;
    expect((await unreadOf("alice")).body.channels.c1).toEqual({ unread: true, mentions: 1 });

    // Everyone's stream carries the message; skip it
    expect(await aliceLaptop.next()).toContain("event: message.created");
    expect(await alicePhone.next()).toContain("event: message.created");
    expect(await bobStream.next()).toContain("event: message.created");

    expect((await read("alice", sent.id)).status).toBe(200);
    expect((await unreadOf("alice")).body.channels.c1).toEqual({ unread: false, mentions: 0 });

    // Both of alice's connections get the read, without the id it was routed by
    const expected = `event: channel.read\ndata: ${JSON.stringify({ type: "channel.read", channelId: "c1", lastReadAt: sent.createdAt })}\n\n`;
    expect(await aliceLaptop.next()).toBe(expected);
    expect(await alicePhone.next()).toBe(expected);

    // Bob's stream holds nothing for it: the next frame he gets is the marker event sent after the read
    publish("s1", { type: "channel.deleted", channel: { id: "c9", name: "x", position: 9, isPrivate: false, serverId: "s1", createdAt: sent.createdAt }, audience: null });
    expect(await bobStream.next()).toContain("event: channel.deleted");

    for (const stream of [aliceLaptop, alicePhone, bobStream]) stream.abort.abort();
  });

  it("never delivers a read to another member, and keeps the person's id off the wire", async () => {
    const bobStream = await openStream("bob");
    publish("s1", { type: "channel.read", userId: "alice", channelId: "c1", lastReadAt: "2026-12-14T10:00:00.000Z" });
    publish("s1", { type: "channel.read", userId: "bob", channelId: "c2", lastReadAt: "2026-12-14T10:00:01.000Z" });

    const frame = await bobStream.next();
    expect(frame).toContain('"channelId":"c2"');
    expect(frame).not.toContain("c1");
    expect(frame).not.toContain("userId");
    bobStream.abort.abort();
  });
});
