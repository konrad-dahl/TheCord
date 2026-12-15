// @vitest-environment node
// Pinning and unpinning through the real routes over an in-memory database: who may, the 50 per channel, one audit entry
// in the same transaction, the live event, the list of pins, and what a private channel keeps from outsiders.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { PIN_LIMIT } from "@/lib/pins";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { PUT as PIN, DELETE as UNPIN } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/pin/route";
import { GET as PINS } from "@/app/api/servers/[id]/channels/[channelId]/pins/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const request = (method: string) => new NextRequest("http://localhost/api", { method });

async function pin(userId: string | null, messageId: string, channelId = "c1", serverId = "s1") {
  session.userId = userId;
  const res = await PIN(request("PUT"), ctx({ id: serverId, channelId, messageId }));
  return { status: res.status, body: await res.json() };
}

async function unpin(userId: string | null, messageId: string, channelId = "c1") {
  session.userId = userId;
  const res = await UNPIN(request("DELETE"), ctx({ id: "s1", channelId, messageId }));
  return { status: res.status, body: await res.json() };
}

async function pins(userId: string | null, channelId = "c1") {
  session.userId = userId;
  const res = await PINS(request("GET"), ctx({ id: "s1", channelId }));
  return { status: res.status, body: await res.json() };
}

const pinnedIds = (channelId = "c1") => db.messages.filter((m) => m.channelId === channelId && m.pinnedAt).map((m) => m.id);

let events: RealtimeEvent[] = [];
let stop: () => void = () => {};
let first: string;

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  for (const [id, name] of [["alice", "Alice"], ["carla", "Carla"], ["bob", "Bob"], ["dana", "Dana"]] as const) db.addUser(id, name);
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.addChannel("c2", "s1");
  db.addChannel("secret", "s1", { isPrivate: true });
  db.join("alice", "s1", "OWNER");
  db.join("carla", "s1", "MODERATOR");
  db.join("bob", "s1", "GUEST");
  first = db.post("c1", "bob", "hello", { authorUserId: "bob" }).id;
  events = [];
  stop();
  stop = subscribe("s1", (event) => events.push(event));
});

afterEach(() => stop());

describe("pinning", () => {
  it.each([["the owner", "alice"], ["a moderator", "carla"]])("lets %s pin: one PIN entry about the author, and message.pinned", async (_n, actor) => {
    const res = await pin(actor, first);
    expect(res.status).toBe(200);
    expect(res.body.message.pinnedAt).toEqual(expect.any(String));
    expect(pinnedIds()).toEqual([first]);
    expect(db.moderation.audit).toMatchObject([{ serverId: "s1", action: "PIN", actorId: actor, targetId: "bob" }]);
    expect(events).toMatchObject([{ type: "message.pinned", audience: null, message: { id: first, channelId: "c1", pinnedAt: res.body.message.pinnedAt } }]);
  });

  it("refuses a guest, a stranger and a person who is signed out, and changes nothing", async () => {
    expect((await pin("bob", first)).status).toBe(403);
    db.addUser("eve", "Eve");
    expect((await pin("eve", first)).status).toBe(403);
    expect((await pin(null, first)).status).toBe(401);
    expect(pinnedIds()).toEqual([]);
    expect(db.moderation.audit).toEqual([]);
    expect(events).toEqual([]);
  });

  it("answers 404 for a message that is not in this channel, and for a channel of another server", async () => {
    const other = db.post("c2", "bob", "elsewhere").id;
    expect((await pin("alice", other, "c1")).status).toBe(404);
    expect((await pin("alice", "no-such-message")).status).toBe(404);
    expect((await pin("alice", first, "c1", "s2")).status).toBe(403);
    expect(db.moderation.audit).toEqual([]);
  });

  it("pins a message that is already pinned once: no second entry, no second event", async () => {
    await pin("alice", first);
    const again = await pin("carla", first);
    expect(again.status).toBe(200);
    expect(db.moderation.audit).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it(`holds a channel to ${PIN_LIMIT} pins: the next is 409 and leaves nothing behind`, async () => {
    const ids = Array.from({ length: PIN_LIMIT + 1 }, (_, i) => db.post("c1", "bob", `message ${i}`).id);
    for (const id of ids.slice(0, PIN_LIMIT)) expect((await pin("alice", id)).status).toBe(200);
    events.length = 0;
    const refused = await pin("alice", ids[PIN_LIMIT]);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "pin_limit", limit: PIN_LIMIT });
    expect(pinnedIds()).toHaveLength(PIN_LIMIT);
    expect(db.moderation.audit).toHaveLength(PIN_LIMIT);
    expect(events).toEqual([]);

    // A place frees up when one is taken off, and the limit is per channel
    expect((await unpin("alice", ids[0])).status).toBe(200);
    expect((await pin("alice", ids[PIN_LIMIT])).status).toBe(200);
    expect((await pin("alice", db.post("c2", "bob", "other channel").id, "c2")).status).toBe(200);
  });

  it("takes the count and the write under a lock on the channel's row", async () => {
    await pin("alice", first);
    const sql = db.prisma.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(sql[0].join("?")).toMatch(/FROM "Channel" WHERE "id" = \? FOR UPDATE/);
    expect(sql[1]).toBe("c1");
  });

  it("rolls the pin back when its entry cannot be written", async () => {
    const real = db.moderation.models.auditEntry.create;
    db.moderation.models.auditEntry.create = async () => {
      throw new Error("down");
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await pin("alice", first);
    db.moderation.models.auditEntry.create = real;
    expect(res.status).toBe(500);
    expect(pinnedIds()).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe("unpinning", () => {
  it("takes the pin off: one UNPIN entry and message.unpinned", async () => {
    await pin("alice", first);
    events.length = 0;
    const res = await unpin("carla", first);
    expect(res.status).toBe(200);
    expect(res.body.message.pinnedAt).toBeNull();
    expect(pinnedIds()).toEqual([]);
    expect(db.moderation.audit.map((e) => e.action)).toEqual(["PIN", "UNPIN"]);
    expect(db.moderation.audit[1]).toMatchObject({ actorId: "carla", targetId: "bob" });
    expect(events).toMatchObject([{ type: "message.unpinned", message: { id: first, pinnedAt: null } }]);
  });

  it("writes nothing for a message that is not pinned, and refuses a guest", async () => {
    expect((await unpin("alice", first)).status).toBe(200);
    expect(db.moderation.audit).toEqual([]);
    await pin("alice", first);
    expect((await unpin("bob", first)).status).toBe(403);
    expect(pinnedIds()).toEqual([first]);
  });
});

describe("the list of pins", () => {
  it("is read by every member, the most recently pinned first", async () => {
    const second = db.post("c1", "bob", "second").id;
    await pin("alice", first);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await pin("alice", second);
    const res = await pins("bob");
    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(PIN_LIMIT);
    expect(res.body.pins.map((m: { id: string }) => m.id)).toEqual([second, first]);
  });

  it("answers a stranger 403", async () => {
    db.addUser("eve", "Eve");
    expect((await pins("eve")).status).toBe(403);
    expect((await pins(null)).status).toBe(401);
  });
});

describe("a private channel", () => {
  it("is a missing one to a person who is not on it, for the list and for the pin", async () => {
    db.join("dana", "s1", "GUEST");
    const hidden = db.post("secret", "bob", "secret talk").id;
    expect((await pins("dana", "secret")).status).toBe(404);
    expect((await pin("dana", hidden, "secret")).status).toBe(404);
    // A moderator reads every channel, so may pin there; the event reaches only the channel's readers
    expect((await pin("carla", hidden, "secret")).status).toBe(200);
    expect(events).toMatchObject([{ type: "message.pinned", audience: expect.arrayContaining(["alice", "carla"]) }]);
    expect((events[0] as { audience: string[] }).audience).not.toContain("dana");
  });
});
