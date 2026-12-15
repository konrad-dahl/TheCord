// @vitest-environment node
// Presence and typing through the real routes and the real bus over an in-memory database: a new stream first hears
// the presence of the server's members, a member's stream opening and closing moves their dot for the people they
// share a server with and for no one else, typing reaches the server it was sent in, the rate limit, and the guest in a
// read-only server. Frames are read off the stream as a browser would receive them.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publish } from "@/lib/realtime/bus";
import { IDLE_AFTER_MS, OFFLINE_GRACE_MS, presence } from "@/lib/realtime/presence";
import { resetTypingLimit } from "@/lib/realtime/typing-limit";
import { TYPING_INTERVAL_MS } from "@/lib/realtime/typing";

const { db, session, restricted } = await vi.hoisted(async () => {
  const { createFakeChatDb } = await import("./fake-chat-db");
  return { db: createFakeChatDb(), session: { userId: null as string | null }, restricted: new Set<string>() };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/rbac", () => {
  const memberOf = (userId: string, serverId: string) => db.members.find((m) => m.userId === userId && m.serverId === serverId) ?? null;
  return {
    getServerMember: async (userId: string, serverId: string) => memberOf(userId, serverId),
    canPost: async (userId: string, serverId: string) => {
      const member = memberOf(userId, serverId);
      return Boolean(member) && !(restricted.has(serverId) && member!.role === "GUEST");
    },
  };
});

import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";
import { POST as TYPING } from "@/app/api/servers/[id]/channels/[channelId]/typing/route";
import { POST as VISIBILITY } from "@/app/api/presence/route";

const as = (userId: string | null) => {
  session.userId = userId;
};
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const decoder = new TextDecoder();
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** A frame as {event, data}. */
const parse = (frame: string) => {
  const event = /^event: (.+)$/m.exec(frame)?.[1];
  const data = /^data: (.+)$/m.exec(frame)?.[1];
  return { event, data: data ? JSON.parse(data) : null, raw: frame };
};

const open: { abort: AbortController }[] = [];

/** Open the server's stream as one person, the way a browser's EventSource would. */
async function openStream(userId: string, serverId: string, tab = `tab-${userId}-0001`) {
  as(userId);
  const abort = new AbortController();
  open.push({ abort });
  const response = await STREAM(new NextRequest(`http://localhost/api/servers/${serverId}/stream?tab=${tab}`, { signal: abort.signal }), ctx({ id: serverId }));
  const reader = response.body!.getReader();
  await reader.read(); // retry and the first comment

  /** Everything the stream holds up to a marker published now: the frames that came before it, parsed. */
  const settled = async () => {
    publish(serverId, { type: "channel.deleted", channel: { id: "marker", name: "marker", position: 0, isPrivate: false, serverId, createdAt: "2026-12-14T10:00:00.000Z" }, audience: null });
    const frames: ReturnType<typeof parse>[] = [];
    for (;;) {
      const frame = parse(decoder.decode((await reader.read()).value));
      if (frame.event === "channel.deleted" && frame.data.channel.id === "marker") return frames;
      frames.push(frame);
    }
  };
  /** The presence frames in what came, as userId: state. */
  const presenceSeen = async () =>
    Object.fromEntries((await settled()).filter((f) => f.event === "presence.changed").map((f) => [f.data.userId, f.data.state]));
  return { abort, settled, presenceSeen, close: () => abort.abort() };
}

const typing = async (userId: string, serverId = "s1", channelId = "c1") => {
  as(userId);
  return TYPING(new NextRequest("http://localhost/api", { method: "POST" }), ctx({ id: serverId, channelId }));
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
  presence.reset();
  resetTypingLimit();
  restricted.clear();
  db.users.length = db.members.length = db.channels.length = 0;
  for (const [id, name] of [["alice", "Alice"], ["bob", "Bob"], ["carla", "Carla"], ["gus", "Gus"]]) db.addUser(id, name);
  db.addChannel("c1", "s1", "general");
  db.addChannel("c2", "s2", "general");
  db.addChannel("c3", "s3", "announcements");
  db.join("alice", "s1");
  db.join("bob", "s1");
  db.join("carla", "s2");
  db.join("alice", "s3", "OWNER");
  db.join("gus", "s3", "GUEST");
  restricted.add("s3");
});

afterEach(async () => {
  for (const { abort } of open.splice(0)) abort.abort();
  vi.useRealTimers();
});

describe("presence on the stream", () => {
  it("tells a new stream the presence of the server's members first", async () => {
    const bob = await openStream("bob", "s1");
    const alice = await openStream("alice", "s1");
    // alice and bob are in the server; alice's own connection counts, and carla (another server) is not part of it
    const first = (await alice.settled()).filter((f) => f.event === "presence.changed").map((f) => f.data);
    expect(first).toEqual(expect.arrayContaining([{ type: "presence.changed", userId: "alice", state: "online" }, { type: "presence.changed", userId: "bob", state: "online" }]));
    expect([...new Set(first.map((e) => e.userId))].sort()).toEqual(["alice", "bob"]);
    bob.close();
  });

  it("lists a member who is not connected as offline, so a reconnect starts from the truth", async () => {
    const alice = await openStream("alice", "s1");
    const snapshot = (await alice.settled()).filter((f) => f.event === "presence.changed").map((f) => f.data);
    expect(snapshot).toContainEqual({ type: "presence.changed", userId: "bob", state: "offline" });
  });

  it("proves the flow: alice sees bob go online when his stream opens and offline when it closes", async () => {
    const alice = await openStream("alice", "s1");
    await alice.settled();

    const bob = await openStream("bob", "s1");
    await vi.advanceTimersByTimeAsync(0);
    expect(await alice.presenceSeen()).toEqual({ bob: "online" });

    bob.close();
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS - 1);
    expect(await alice.presenceSeen()).toEqual({}); // still inside the grace
    await vi.advanceTimersByTimeAsync(1);
    expect(await alice.presenceSeen()).toEqual({ bob: "offline" });
  });

  it("does not show bob offline when his reload reconnects inside the grace", async () => {
    const alice = await openStream("alice", "s1");
    const bob = await openStream("bob", "s1");
    await vi.advanceTimersByTimeAsync(0);
    await alice.settled();

    bob.close();
    await vi.advanceTimersByTimeAsync(1000);
    await openStream("bob", "s1", "tab-bob-0002");
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS * 2);
    expect(await alice.presenceSeen()).toEqual({});
  });

  it("reaches only the members of a server the person belongs to", async () => {
    const carla = await openStream("carla", "s2");
    await carla.settled();
    const bob = await openStream("bob", "s1");
    await vi.advanceTimersByTimeAsync(0);
    bob.close();
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS);

    // bob belongs to s1 only: carla's stream, in s2, saw neither his coming nor his going
    expect(await carla.presenceSeen()).toEqual({});
  });

  it("goes to every server a person belongs to, wherever their stream is", async () => {
    // alice is in s1 and s3; she is connected to s1 only
    const gus = await openStream("gus", "s3");
    await gus.settled();
    const alice = await openStream("alice", "s1");
    await vi.advanceTimersByTimeAsync(0);
    expect(await gus.presenceSeen()).toEqual({ alice: "online" });
    alice.close();
  });

  it("names a person by id and state only: no name and no email address on the wire", async () => {
    const alice = await openStream("alice", "s1");
    await openStream("bob", "s1");
    await vi.advanceTimersByTimeAsync(0);
    const frames = (await alice.settled()).filter((f) => f.event === "presence.changed");
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(Object.keys(frame.data).sort()).toEqual(["state", "type", "userId"]);
      expect(frame.raw).not.toContain("@");
      expect(frame.raw).not.toContain("Bob");
    }
  });

  it("turns a person idle five minutes after their only tab is hidden, and online when it is shown", async () => {
    const alice = await openStream("alice", "s1");
    await openStream("bob", "s1", "tab-bob-0001");
    await vi.advanceTimersByTimeAsync(0);
    await alice.settled();

    as("bob");
    expect((await VISIBILITY(new NextRequest("http://localhost/api/presence", json({ tab: "tab-bob-0001", visible: false })))).status).toBe(204);
    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS);
    expect(await alice.presenceSeen()).toEqual({ bob: "idle" });

    await VISIBILITY(new NextRequest("http://localhost/api/presence", json({ tab: "tab-bob-0001", visible: true })));
    await vi.advanceTimersByTimeAsync(0);
    expect(await alice.presenceSeen()).toEqual({ bob: "online" });
  });

  it("refuses a visibility report without a session or with a bad body", async () => {
    as(null);
    expect((await VISIBILITY(new NextRequest("http://localhost/api/presence", json({ tab: "tab-bob-0001", visible: false })))).status).toBe(401);
    as("bob");
    for (const body of [{ visible: true }, { tab: "x", visible: true }, { tab: "tab-bob-0001", visible: "no" }, null]) {
      expect((await VISIBILITY(new NextRequest("http://localhost/api/presence", json(body)))).status).toBe(400);
    }
  });
});

describe("typing", () => {
  it("proves the flow: alice's stream hears bob type, a member of another server hears nothing", async () => {
    const alice = await openStream("alice", "s1");
    const carla = await openStream("carla", "s2");
    await alice.settled();
    await carla.settled();

    expect((await typing("bob")).status).toBe(204);

    const heard = (await alice.settled()).filter((f) => f.event === "typing");
    expect(heard.map((f) => f.raw)).toEqual([`event: typing\ndata: ${JSON.stringify({ type: "typing", channelId: "c1", userId: "bob" })}\n\n`]);
    expect((await carla.settled()).filter((f) => f.event === "typing")).toEqual([]);
  });

  it("stores nothing: the route touches no table", async () => {
    await typing("bob");
    // the fake database has no write for typing at all; what it did read is the member and the channel
    expect(db.prisma.channel.findFirst).toHaveBeenCalled();
    expect(db.messages).toHaveLength(0);
  });

  it("answers 429 with Retry-After to a second signal inside three seconds, and publishes nothing for it", async () => {
    const alice = await openStream("alice", "s1");
    await alice.settled();

    expect((await typing("bob")).status).toBe(204);
    await vi.advanceTimersByTimeAsync(TYPING_INTERVAL_MS - 1);
    const refused = await typing("bob");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("1");
    expect((await alice.settled()).filter((f) => f.event === "typing")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect((await typing("bob")).status).toBe(204);
    expect((await alice.settled()).filter((f) => f.event === "typing")).toHaveLength(1);
  });

  it("limits each member on their own", async () => {
    expect((await typing("bob")).status).toBe(204);
    expect((await typing("alice")).status).toBe(204);
    expect((await typing("bob")).status).toBe(429);
  });

  it("refuses a guest in a read-only server, and tells no one", async () => {
    const owner = await openStream("alice", "s3");
    await owner.settled();

    expect((await typing("gus", "s3", "c3")).status).toBe(403);
    expect((await owner.settled()).filter((f) => f.event === "typing")).toEqual([]);

    // the refusal does not use up the guest's slot, and the owner of the same server may type
    expect((await typing("alice", "s3", "c3")).status).toBe(204);
  });

  it("refuses someone who is not a member, a missing session and a channel of another server", async () => {
    expect((await typing("carla", "s1")).status).toBe(403);
    as(null);
    expect((await TYPING(new NextRequest("http://localhost/api", { method: "POST" }), ctx({ id: "s1", channelId: "c1" }))).status).toBe(401);
    expect((await typing("bob", "s1", "c2")).status).toBe(404);
    expect((await typing("bob", "s1", "nope")).status).toBe(404);
  });

  it("does not use a member's slot on a refused request", async () => {
    expect((await typing("bob", "s1", "nope")).status).toBe(404);
    expect((await typing("bob")).status).toBe(204);
  });
});
