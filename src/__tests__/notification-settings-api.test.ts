// @vitest-environment node
// Notification settings through the real routes over the in-memory database (fake-chat-db.ts): what a person can set, that
// it is kept per member and follows them, and what each of the three levels does on the two paths it governs, the unread
// state (GET /api/servers/[id]/unread) and the alert on the person's own stream (GET /api/me/stream). A setting never
// grants access: a private channel the person cannot read stays unread-free, alert-free and a 404 for a setting.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { GET as SETTINGS, PUT as SET } from "@/app/api/servers/[id]/notifications/route";
import { POST as IMPORT } from "@/app/api/me/notification-import/route";
import { GET as UNREAD } from "@/app/api/servers/[id]/unread/route";
import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { GET as USER_STREAM } from "@/app/api/me/stream/route";

const as = (userId: string | null) => {
  session.userId = userId;
};
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const body = (method: string, data: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });

async function put(userId: string, data: unknown, serverId = "s1") {
  as(userId);
  const res = await SET(new NextRequest("http://localhost/api", body("PUT", data)), ctx({ id: serverId }));
  return { status: res.status, body: await res.json() };
}
async function settingsOf(userId: string, serverId = "s1") {
  as(userId);
  const res = await SETTINGS(new NextRequest("http://localhost/api"), ctx({ id: serverId }));
  return { status: res.status, body: await res.json() };
}
async function unreadOf(userId: string, serverId = "s1") {
  as(userId);
  const res = await UNREAD(new NextRequest("http://localhost/api"), ctx({ id: serverId }));
  return (await res.json()).channels as Record<string, { unread: boolean; mentions: number }>;
}
async function send(userId: string, content: string, over: { channelId?: string; replyToId?: string } = {}) {
  as(userId);
  const res = await SEND(
    new NextRequest(
      "http://localhost/api",
      body("POST", { clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1, replyToId: over.replyToId }),
    ),
    ctx({ id: "s1", channelId: over.channelId ?? "c1" }),
  );
  return { status: res.status, body: await res.json() };
}

const decoder = new TextDecoder();
const aborts: AbortController[] = [];

/** Opens a person's user stream; resolves to what they have heard so far, by event type. */
async function listen(userId: string) {
  as(userId);
  const abort = new AbortController();
  aborts.push(abort);
  const res = await USER_STREAM(new NextRequest("http://localhost/api/me/stream", { signal: abort.signal }));
  const reader = res.body!.getReader();
  await reader.read(); // the connect frame
  let received = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      received += decoder.decode(value);
    }
  })().catch(() => {});
  const frames = () => received.split("\n\n").filter((f) => f.includes("\ndata: ")).map((f) => JSON.parse(f.split("\ndata: ")[1]));
  return {
    alerts: () => frames().filter((f) => f.type === "mention.created").map((f) => ({ reason: f.mention.reason as string, channelId: f.mention.channelId as string })),
    changes: () => frames().filter((f) => f.type === "notifications.changed"),
  };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const memberOf = (userId: string) => db.members.find((m) => m.userId === userId && m.serverId === "s1")!;

beforeEach(() => {
  vi.clearAllMocks();
  db.users.length = db.members.length = db.channels.length = db.channelMembers.length = db.messages.length = db.reads.length = db.settings.length = 0;
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", "Carla");
  db.nameServer("s1", "Design crew");
  db.addChannel("c1", "s1", "general");
  db.addChannel("c2", "s1", "critique");
  db.join("alice", "s1");
  db.join("bob", "s1");
  db.join("carla", "s1");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const abort of aborts.splice(0)) abort.abort();
  vi.restoreAllMocks();
});

describe("setting a level", () => {
  it("stores one of the three levels for the server, and for a channel, per member", async () => {
    expect((await put("alice", { level: "MUTED" })).body.settings).toEqual({ server: "MUTED", channels: {} });
    expect((await put("alice", { channelId: "c2", level: "ALL" })).body.settings).toEqual({ server: "MUTED", channels: { c2: "ALL" } });
    expect((await put("alice", { channelId: "c1", level: "MENTIONS" })).body.settings).toEqual({ server: "MUTED", channels: { c1: "MENTIONS", c2: "ALL" } });

    expect(db.settings.map((row) => [row.memberId, row.channelId, row.level])).toEqual([
      [memberOf("alice").id, null, "MUTED"],
      [memberOf("alice").id, "c2", "ALL"],
      [memberOf("alice").id, "c1", "MENTIONS"],
    ]);
    // Bob's settings are his own
    expect((await settingsOf("bob")).body.settings).toEqual({ server: null, channels: {} });
  });

  it("changes a setting in place rather than adding a second row, and clears one with null", async () => {
    await put("alice", { channelId: "c1", level: "MUTED" });
    await put("alice", { channelId: "c1", level: "MENTIONS" });
    expect(db.settings).toHaveLength(1);
    expect((await settingsOf("alice")).body.settings.channels).toEqual({ c1: "MENTIONS" });

    expect((await put("alice", { channelId: "c1", level: null })).body.settings).toEqual({ server: null, channels: {} });
    expect(db.settings).toHaveLength(0);
  });

  it("is the same on another device: the settings are read from the account", async () => {
    await put("alice", { level: "MENTIONS" });
    // A different browser has no state of its own; it asks the account
    expect((await settingsOf("alice")).body.settings.server).toBe("MENTIONS");
  });

  it("refuses a level that is not one of the three, and a person outside the server", async () => {
    expect((await put("alice", { level: "LOUD" })).status).toBe(400);
    expect((await put("alice", {})).status).toBe(400);
    expect(db.settings).toHaveLength(0);

    db.addUser("dmitri", "Dmitri");
    expect((await put("dmitri", { level: "MUTED" })).status).toBe(403);
    expect((await settingsOf("dmitri")).status).toBe(403);
    as(null);
    expect((await SET(new NextRequest("http://localhost/api", body("PUT", { level: "MUTED" })), ctx({ id: "s1" }))).status).toBe(401);
  });

  it("answers 404 for a channel that is not this server's, as for one that does not exist", async () => {
    db.addChannel("elsewhere", "s2", "other");
    expect((await put("alice", { channelId: "elsewhere", level: "MUTED" })).status).toBe(404);
    expect((await put("alice", { channelId: "nothing", level: "MUTED" })).status).toBe(404);
    expect(db.settings).toHaveLength(0);
  });

  it("tells the person's other open pages, and nobody else's", async () => {
    const laptop = await listen("alice");
    const phone = await listen("alice");
    const bob = await listen("bob");
    await put("alice", { level: "MUTED" });
    await flush();
    expect(laptop.changes()).toEqual([{ type: "notifications.changed", serverId: "s1" }]);
    expect(phone.changes()).toHaveLength(1);
    expect(bob.changes()).toEqual([]);
  });
});

describe("a setting never grants access", () => {
  beforeEach(() => {
    db.addChannel("secret", "s1", "inner-circle", { isPrivate: true });
    db.listOn("secret", memberOf("carla").id);
  });

  it("is refused with the answer for a missing channel when the person cannot read the channel", async () => {
    const hidden = await put("alice", { channelId: "secret", level: "ALL" });
    const missing = await put("alice", { channelId: "no-such-channel", level: "ALL" });
    expect(hidden.status).toBe(404);
    expect(hidden.body).toEqual(missing.body);
    expect(db.settings).toHaveLength(0);
  });

  it("is accepted for the guest who is listed on it", async () => {
    expect((await put("carla", { channelId: "secret", level: "MENTIONS" })).status).toBe(200);
    expect((await settingsOf("carla")).body.settings.channels).toEqual({ secret: "MENTIONS" });
  });

  it("shows no channel the person cannot read, even when a row for it is there (a person who was taken off the list)", async () => {
    db.setLevel(memberOf("alice").id, "secret", "ALL");
    expect((await settingsOf("alice")).body.settings).toEqual({ server: null, channels: {} });
  });

  it("leaves the channel out of the person's unread and raises no alert, whatever they set on it", async () => {
    db.setLevel(memberOf("alice").id, "secret", "ALL");
    db.setLevel(memberOf("alice").id, null, "ALL");
    const alice = await listen("alice");
    await send("carla", "secret news for <@alice>", { channelId: "secret" });
    await send("carla", "and to everyone", { channelId: "secret" });
    await flush();
    expect(alice.alerts()).toEqual([]);
    expect(Object.keys(await unreadOf("alice"))).toEqual(["c1", "c2"]);
  });

  it("still reaches the listed guest who set it to all messages", async () => {
    db.setLevel(memberOf("carla").id, "secret", "ALL");
    db.listOn("secret", memberOf("bob").id);
    const carla = await listen("carla");
    await send("bob", "inside", { channelId: "secret" });
    await flush();
    expect(carla.alerts()).toEqual([{ reason: "message", channelId: "secret" }]);
  });
});

describe("what a level does to the unread state", () => {
  const bob = () => memberOf("bob").id;

  it("all messages: every message from someone else is unread, a mention counts", async () => {
    db.setLevel(memberOf("alice").id, "c1", "ALL");
    db.post("c1", bob(), "plain");
    db.post("c1", bob(), "ping", ["alice"]);
    expect((await unreadOf("alice")).c1).toEqual({ unread: true, mentions: 1 });
  });

  it("no setting at all is all messages, as before settings existed", async () => {
    db.post("c1", bob(), "plain");
    expect((await unreadOf("alice")).c1).toEqual({ unread: true, mentions: 0 });
  });

  it("mentions only: a plain message is not unread", async () => {
    db.setLevel(memberOf("alice").id, "c1", "MENTIONS");
    db.post("c1", bob(), "plain");
    db.post("c1", bob(), "more plain");
    expect((await unreadOf("alice")).c1).toEqual({ unread: false, mentions: 0 });
  });

  it("mentions only: a mention of the person is unread and counted", async () => {
    db.setLevel(memberOf("alice").id, "c1", "MENTIONS");
    db.post("c1", bob(), "plain");
    db.post("c1", bob(), "ping <@alice>", ["alice"]);
    expect((await unreadOf("alice")).c1).toEqual({ unread: true, mentions: 1 });
  });

  it("mentions only: a reply to the person's message is unread, a reply to someone else's is not", async () => {
    db.setLevel(memberOf("alice").id, "c1", "MENTIONS");
    const mine = db.post("c1", memberOf("alice").id, "my question");
    const theirs = db.post("c1", bob(), "bob's remark");
    db.post("c1", memberOf("carla").id, "to bob", [], theirs.id);
    expect((await unreadOf("alice")).c1).toEqual({ unread: false, mentions: 0 });

    db.post("c1", memberOf("carla").id, "to alice", [], mine.id);
    expect((await unreadOf("alice")).c1).toEqual({ unread: true, mentions: 0 });
  });

  it("muted: nothing is unread and no mention is counted, not even a mention of the person", async () => {
    db.setLevel(memberOf("alice").id, "c1", "MUTED");
    const mine = db.post("c1", memberOf("alice").id, "my question");
    db.post("c1", bob(), "plain");
    db.post("c1", bob(), "ping", ["alice"]);
    db.post("c1", bob(), "answer", [], mine.id);
    expect((await unreadOf("alice")).c1).toEqual({ unread: false, mentions: 0 });
    // Bob's view of the same messages is untouched
    db.post("c1", memberOf("alice").id, "hello");
    expect((await unreadOf("bob")).c1.unread).toBe(true);
  });

  it("a channel follows the server's default, and its own setting wins over it", async () => {
    db.setLevel(memberOf("alice").id, null, "MUTED");
    db.setLevel(memberOf("alice").id, "c2", "ALL");
    db.post("c1", bob(), "in a channel that follows the server");
    db.post("c2", bob(), "in a channel with its own setting");
    expect(await unreadOf("alice")).toEqual({ c1: { unread: false, mentions: 0 }, c2: { unread: true, mentions: 0 } });
  });

  it("a channel set to follow the server again (its row cleared) goes back to the server's level", async () => {
    db.setLevel(memberOf("alice").id, null, "MENTIONS");
    await put("alice", { channelId: "c1", level: "ALL" });
    db.post("c1", bob(), "plain");
    expect((await unreadOf("alice")).c1.unread).toBe(true);
    await put("alice", { channelId: "c1", level: null });
    expect((await unreadOf("alice")).c1.unread).toBe(false);
  });

  it("belongs to the member: the same messages are unread for the person who did not turn them down", async () => {
    db.setLevel(memberOf("alice").id, null, "MUTED");
    db.post("c1", bob(), "plain");
    expect((await unreadOf("alice")).c1.unread).toBe(false);
    expect((await unreadOf("carla")).c1.unread).toBe(true);
  });
});

describe("what a level does to the alerts on the person's stream", () => {
  /** Alice sets a level for c1, then carla writes a mention, a reply to alice, and a plain message; what alice hears is returned. */
  async function heardBy(level: string | null, over: { server?: boolean } = {}) {
    if (level) db.setLevel(memberOf("alice").id, over.server ? null : "c1", level);
    const alice = await listen("alice");
    const mine = db.post("c1", memberOf("alice").id, "my question");
    await send("carla", "ping <@alice>");
    await send("carla", "an answer", { replyToId: mine.id });
    await send("carla", "something else");
    await flush();
    return alice.alerts().map((a) => a.reason);
  }

  it("with nothing set: a mention and a reply, as before; a plain message makes no noise", async () => {
    expect(await heardBy(null)).toEqual(["mention", "reply"]);
  });

  it("all messages, chosen: a mention, a reply and every other message", async () => {
    expect(await heardBy("ALL")).toEqual(["mention", "reply", "message"]);
  });

  it("mentions only: a mention of them or a reply to them, and nothing else", async () => {
    expect(await heardBy("MENTIONS")).toEqual(["mention", "reply"]);
  });

  it("muted: nothing at all, not even a mention", async () => {
    expect(await heardBy("MUTED")).toEqual([]);
  });

  it("a server's default governs its channels (muting the server mutes them all)", async () => {
    expect(await heardBy("MUTED", { server: true })).toEqual([]);
  });

  it("a channel set to all messages is heard in full inside a muted server", async () => {
    db.setLevel(memberOf("alice").id, null, "MUTED");
    db.setLevel(memberOf("alice").id, "c1", "ALL");
    const alice = await listen("alice");
    await send("carla", "plain in c1");
    await send("carla", "plain in c2", { channelId: "c2" });
    await send("carla", "ping <@alice> in c2", { channelId: "c2" });
    await flush();
    expect(alice.alerts()).toEqual([{ reason: "message", channelId: "c1" }]);
  });

  it("tells a person once, with the strongest reason, when a message mentions and answers them", async () => {
    db.setLevel(memberOf("alice").id, "c1", "ALL");
    const alice = await listen("alice");
    const mine = db.post("c1", memberOf("alice").id, "my question");
    await send("carla", "<@alice> here you go", { replyToId: mine.id });
    await flush();
    expect(alice.alerts()).toEqual([{ reason: "mention", channelId: "c1" }]);
  });

  it("never tells the author about their own message, and tells only the people who set it", async () => {
    db.setLevel(memberOf("carla").id, "c1", "ALL");
    db.setLevel(memberOf("bob").id, "c1", "MUTED");
    const alice = await listen("alice");
    const bob = await listen("bob");
    const carla = await listen("carla");
    await send("carla", "to the room");
    await flush();
    expect(alice.alerts()).toEqual([]);
    expect(bob.alerts()).toEqual([]);
    expect(carla.alerts()).toEqual([]);

    await send("bob", "from bob");
    await flush();
    expect(carla.alerts()).toEqual([{ reason: "message", channelId: "c1" }]);
    expect(bob.alerts()).toEqual([]);
  });

  it("reaches every open device of the person", async () => {
    db.setLevel(memberOf("alice").id, "c1", "ALL");
    const laptop = await listen("alice");
    const phone = await listen("alice");
    await send("carla", "hello");
    await flush();
    expect(laptop.alerts()).toHaveLength(1);
    expect(phone.alerts()).toHaveLength(1);
  });
});

describe("moving the old browser-only mutes to the account", () => {
  async function importMuted(userId: string, mutedServers: unknown) {
    as(userId);
    const res = await IMPORT(new NextRequest("http://localhost/api", body("POST", { mutedServers })));
    return { status: res.status, body: await res.json() };
  }

  it("mutes each of the person's servers on the list, and ignores a server they are not in", async () => {
    db.join("alice", "s2");
    expect((await importMuted("alice", ["s1", "s2", "s9"])).body).toEqual({ muted: 2 });
    expect(db.settings.map((row) => [row.memberId, row.channelId, row.level])).toEqual([
      [memberOf("alice").id, null, "MUTED"],
      ["member-alice-s2", null, "MUTED"],
    ]);
    expect((await unreadOf("alice")).c1).toEqual({ unread: false, mentions: 0 });
  });

  it("keeps a level the person already chose on the account", async () => {
    db.setLevel(memberOf("alice").id, null, "ALL");
    expect((await importMuted("alice", ["s1"])).body).toEqual({ muted: 0 });
    expect((await settingsOf("alice")).body.settings.server).toBe("ALL");
  });

  it("is the same when sent twice", async () => {
    await importMuted("alice", ["s1"]);
    expect((await importMuted("alice", ["s1"])).body).toEqual({ muted: 0 });
    expect(db.settings).toHaveLength(1);
  });

  it("refuses a body that is not a list of ids, and a person who is not signed in", async () => {
    expect((await importMuted("alice", "s1")).status).toBe(400);
    as(null);
    expect((await IMPORT(new NextRequest("http://localhost/api", body("POST", { mutedServers: [] })))).status).toBe(401);
  });
});
