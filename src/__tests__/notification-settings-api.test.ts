// @vitest-environment node
// Notification settings through the real routes over the in-memory database (fake-chat-db.ts): what a person can set, and that it is
// kept per member and follows them. What a level does to the counts is worked out on the device (notification-levels.test.ts). A
// setting never grants access: a private channel the person cannot read is a 404 for a setting.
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
    changes: () => frames().filter((f) => f.type === "notifications.changed"),
  };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const memberOf = (userId: string) => db.members.find((m) => m.userId === userId && m.serverId === "s1")!;

beforeEach(() => {
  vi.clearAllMocks();
  db.users.length = db.members.length = db.channels.length = db.channelMembers.length = db.settings.length = 0;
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
