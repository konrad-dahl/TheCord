// @vitest-environment node
// Voice through the real routes over an in-memory database (fake-voice-db.ts), with the real rbac.ts under them: who may
// join and with what right to speak, leaving, muting and deafening yourself, what an owner and a
// moderator may do to another member (mute, move) and the ladder that limits it, the media server's webhook, and the
// clean-up when a member is kicked, banned or timed out. The media server is a stub of fetch that records the calls.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFor, subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { verifyJwt } from "@/lib/voice/livekit";
import { endSuspendedConnections } from "@/lib/suspension-watch";
import { dropVoiceOfDevice, endUnencryptedCalls, startUnencryptedCallsEnd } from "@/lib/voice-db";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeVoiceDb } = await import("./fake-voice-db");
  return { db: createFakeVoiceDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { GET as LIST } from "@/app/api/servers/[id]/voice/route";
import { POST as JOIN, DELETE as LEAVE, PATCH as STATE } from "@/app/api/servers/[id]/channels/[channelId]/voice/route";
import { PATCH as MODERATE } from "@/app/api/servers/[id]/members/[memberId]/voice/route";
import { DELETE as KICK } from "@/app/api/servers/[id]/members/[memberId]/route";
import { POST as BAN } from "@/app/api/servers/[id]/members/[memberId]/ban/route";
import { PUT as TIME_OUT } from "@/app/api/servers/[id]/members/[memberId]/timeout/route";
import { POST as WEBHOOK } from "@/app/api/voice/webhook/route";
import { signJwt } from "@/lib/voice/livekit";
import { createHash } from "node:crypto";

const SECRET = "test-secret-test-secret-test-secret";
const KEY = "APItestkey";
const ENV = { LIVEKIT_URL: "wss://voice.example.test", LIVEKIT_API_KEY: KEY, LIVEKIT_API_SECRET: SECRET };

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const as = (userId: string | null) => {
  session.userId = userId;
};
const json = (method: string, payload?: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
});
const url = "http://localhost/api";
const memberId = (userId: string, serverId = "s1") => `member-${userId}-${serverId}`;

/** Each person's one device, which is in the encrypted group of every server they are a member of. */
const deviceOf = (userId: string) => `11111111-1111-4111-8111-${userId.charCodeAt(0).toString(16).padStart(12, "0")}`;
const DEVICE = deviceOf("bob");
const joinWith = (body: unknown, channelId = "lounge", serverId = "s1") => JOIN(new NextRequest(url, json("POST", body)), ctx({ id: serverId, channelId }));
const join = (channelId: string, serverId = "s1") => joinWith({ deviceId: deviceOf(session.userId ?? "nobody"), voiceE2ee: 1 }, channelId, serverId);
const leave = (channelId: string, serverId = "s1") => LEAVE(new NextRequest(url, json("DELETE")), ctx({ id: serverId, channelId }));
const say = (channelId: string, body: unknown, serverId = "s1") => STATE(new NextRequest(url, json("PATCH", body)), ctx({ id: serverId, channelId }));
const moderate = (target: string, body: unknown, serverId = "s1") =>
  MODERATE(new NextRequest(url, json("PATCH", body)), ctx({ id: serverId, memberId: memberId(target, serverId) }));

// The media server: every call it gets, and what it answers (a status per action; 200 when none is set)
let calls: { action: string; body: Record<string, unknown>; token: string }[] = [];
let answers: Record<string, number> = {};
let events: RealtimeEvent[] = [];
let stop: () => void = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  db.reset();
  for (const name of ["alice", "bob", "carla", "dmitri", "erin"]) db.addUser(name, name[0].toUpperCase() + name.slice(1));
  db.addServer("s1", "alice");
  db.addServer("s2", "alice");
  db.addChannel("text", "s1");
  db.addChannel("lounge", "s1", "VOICE");
  db.addChannel("booth", "s1", "VOICE");
  db.addChannel("other", "s2", "VOICE");
  db.join("alice", "s1", "OWNER");
  db.join("carla", "s1", "MODERATOR");
  db.join("erin", "s1", "MODERATOR");
  db.join("bob", "s1");
  db.join("dmitri", "s1");
  db.join("alice", "s2", "OWNER");
  for (const { id } of db.users) {
    db.addDevice(deviceOf(id), id);
    for (const server of ["s1", "s2"]) db.addToGroup(deviceOf(id), id, server);
  }
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);

  calls = [];
  answers = { GetParticipant: 404 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: { body: string; headers: Record<string, string> }) => {
      const action = String(input).split("/").pop()!;
      calls.push({ action, body: JSON.parse(init.body), token: init.headers.Authorization.replace("Bearer ", "") });
      return new Response("{}", { status: answers[action] ?? 200 });
    }),
  );

  events = [];
  stop = subscribe("s1", (event) => events.push(event));
  as("bob");
});

afterEach(() => {
  stop();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const types = () => events.map((e) => e.type);

describe("GET /api/servers/[id]/voice", () => {
  it("needs a session and a membership", async () => {
    as(null);
    expect((await LIST(new NextRequest(url), ctx({ id: "s1" }))).status).toBe(401);
    as("bob");
    expect((await LIST(new NextRequest(url), ctx({ id: "s2" }))).status).toBe(403);
  });

  it("lists who is in each voice channel, in the order they came in, with their role and no address", async () => {
    db.enter("dmitri", "lounge");
    db.enter("carla", "booth");
    db.enter("bob", "lounge", { muted: true });
    vi.stubEnv("E2EE_ENABLED", "true");
    const res = await LIST(new NextRequest(url), ctx({ id: "s1" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.available).toBe(true);
    expect(body.participants.map((p: { userId: string }) => p.userId)).toEqual(["dmitri", "carla", "bob"]);
    expect(body.participants[1]).toMatchObject({ userId: "carla", channelId: "booth", memberId: "member-carla-s1", role: "MODERATOR", muted: false, deafened: false, serverMuted: false });
    expect(JSON.stringify(body)).not.toContain("@example.test");
  });

  it.each(["LIVEKIT_API_SECRET", "E2EE_ENABLED"])("says when there are no calls here: without %s", async (name) => {
    vi.stubEnv("E2EE_ENABLED", "true");
    vi.stubEnv(name, "");
    expect((await (await LIST(new NextRequest(url), ctx({ id: "s1" }))).json()).available).toBe(false);
  });

  it("leaves out someone in another server's voice channel", async () => {
    db.enter("alice", "other");
    expect((await (await LIST(new NextRequest(url), ctx({ id: "s1" }))).json()).participants).toEqual([]);
  });
});

describe("joining a voice channel", () => {
  it("needs a session", async () => {
    as(null);
    expect((await join("lounge")).status).toBe(401);
  });

  it("is for members of the server: someone else gets 403 and is put nowhere", async () => {
    as("erin");
    db.members.splice(db.members.findIndex((m) => m.userId === "erin"), 1);
    const res = await join("lounge");
    expect(res.status).toBe(403);
    expect(db.voice).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it("answers 404 for a channel that is not in this server and 400 for a text channel", async () => {
    expect((await join("other")).status).toBe(404);
    expect((await join("nowhere")).status).toBe(404);
    const text = await join("text");
    expect(text.status).toBe(400);
    expect((await text.json()).error).toMatch(/not a voice channel/i);
    expect(db.voice).toHaveLength(0);
  });

  it("answers 503 when voice is not set up, and puts nobody in the room", async () => {
    vi.stubEnv("LIVEKIT_URL", "");
    const res = await join("lounge");
    expect(res.status).toBe(503);
    expect(db.voice).toHaveLength(0);
  });

  it("puts the member in the room and answers with the address and a token for that one room", async () => {
    const res = await join("lounge");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.url).toBe("wss://voice.example.test");
    expect(body.canSpeak).toBe(true);
    expect(body.participant).toMatchObject({ userId: "bob", channelId: "lounge", role: "GUEST", muted: false, deafened: false, serverMuted: false });
    expect(db.voice).toEqual([expect.objectContaining({ userId: "bob", channelId: "lounge" })]);

    // The token is signed with the secret, names this room and this person, and allows the microphone and nothing else
    const claims = verifyJwt(SECRET, body.token)!;
    expect(claims).toMatchObject({ iss: KEY, sub: "bob", name: "Bob" });
    expect(claims.video).toEqual({
      room: "lounge",
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
      canPublishSources: ["microphone"],
    });
    expect(verifyJwt("another-secret", body.token)).toBeNull();
    // It runs out in minutes, not hours: it is also what a person who was removed could still try
    expect((claims.exp as number) - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(60);
  });

  it("tells every client of the server that the member joined, and nothing about an address", async () => {
    await join("lounge");
    expect(events).toEqual([{ type: "voice.joined", participant: expect.objectContaining({ userId: "bob", channelId: "lounge" }), audience: null }]);
    expect(JSON.stringify(events)).not.toContain("@example.test");
  });

  it("asking again for the room they are in gives a new token and tells nobody again", async () => {
    await join("lounge");
    const first = db.voice[0].joinedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const res = await join("lounge");

    expect(res.status).toBe(200);
    expect(db.voice).toHaveLength(1);
    expect(events).toHaveLength(1);
    // The row's joinedAt is when the newest token was made: the webhook reads it
    expect(db.voice[0].joinedAt.getTime()).toBeGreaterThan(first.getTime());
    expect(calls).toEqual([]);
  });

  it("keeps what the person set when they ask again", async () => {
    db.enter("bob", "lounge", { muted: true, deafened: true });
    const { participant } = await (await join("lounge")).json();
    expect(participant).toMatchObject({ muted: true, deafened: true });
  });

  it("is one room at a time: joining another moves the person and the room they left is told to drop them", async () => {
    await join("lounge");
    events = [];
    const res = await join("booth");

    expect(res.status).toBe(200);
    expect(db.voice).toEqual([expect.objectContaining({ userId: "bob", channelId: "booth" })]);
    expect(events).toEqual([{ type: "voice.joined", participant: expect.objectContaining({ channelId: "booth" }), audience: null }]);
    expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob", revoke_token_ts: expect.any(Number) } })]);
  });

  it("is one room across servers: the old server's clients are told the person left", async () => {
    db.join("bob", "s2");
    await join("lounge");
    const other: RealtimeEvent[] = [];
    const unsub = subscribe("s1", (e) => other.push(e));
    await join("other", "s2");
    unsub();

    expect(db.voice).toEqual([expect.objectContaining({ userId: "bob", channelId: "other" })]);
    expect(other).toEqual([{ type: "voice.left", channelId: "lounge", userId: "bob", audience: null }]);
  });

  describe("who may speak", () => {
    const canPublish = async () => verifyJwt(SECRET, (await (await join("lounge")).json()).token)!.video as { canPublish: boolean; canPublishSources: string[] };

    it("a guest of an open server speaks", async () => {
      expect((await canPublish()).canPublish).toBe(true);
    });

    it("a guest of a restricted server listens: the token carries no right to publish", async () => {
      db.servers.find((s) => s.id === "s1")!.isRestricted = true;
      const res = await join("lounge");
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.canSpeak).toBe(false);
      expect(body.canSpeakIfUnmuted).toBe(false);
      expect(verifyJwt(SECRET, body.token)!.video).toMatchObject({ canPublish: false, canSubscribe: true, canPublishSources: [] });
    });

    it("a moderator and the owner of a restricted server speak", async () => {
      db.servers.find((s) => s.id === "s1")!.isRestricted = true;
      for (const person of ["carla", "alice"]) {
        as(person);
        expect((await (await join("lounge")).json()).canSpeak).toBe(true);
      }
    });

    it("a member a moderator muted listens, and keeps listening after leaving and joining again", async () => {
      db.members.find((m) => m.userId === "bob")!.voiceMuted = true;
      expect((await canPublish()).canPublish).toBe(false);
      await leave("lounge");
      expect((await canPublish()).canPublish).toBe(false);
    });

    it("says of a muted member that lifting the mute is enough, and of a muted guest of a restricted server that it is not", async () => {
      db.members.find((m) => m.userId === "bob")!.voiceMuted = true;
      const open = await (await join("lounge")).json();
      expect(open).toMatchObject({ canSpeak: false, canSpeakIfUnmuted: true });

      db.servers.find((s) => s.id === "s1")!.isRestricted = true;
      const restricted = await (await join("lounge")).json();
      expect(restricted).toMatchObject({ canSpeak: false, canSpeakIfUnmuted: false });
    });
  });

  it("refuses a member who is timed out, with when it ends and why, and puts them nowhere", async () => {
    const until = new Date(Date.now() + 3600_000);
    db.moderation.timeouts.push({ serverId: "s1", userId: "bob", until, reason: "Shouting" });
    const res = await join("lounge");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "timed_out", until: until.toISOString(), reason: "Shouting" });
    expect(db.voice).toHaveLength(0);
  });

  it("lets a member back in when the timeout has run out", async () => {
    db.moderation.timeouts.push({ serverId: "s1", userId: "bob", until: new Date(Date.now() - 1000), reason: "Old" });
    expect((await join("lounge")).status).toBe(200);
  });
});

describe("a join that comes back by itself", () => {
  const LAPTOP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const PHONE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const press = (seat: string, channelId = "lounge") => joinWith({ deviceId: DEVICE, voiceE2ee: 1, seat }, channelId);
  const back = (seat: string, why: string, channelId = "lounge", more: object = {}) =>
    joinWith({ deviceId: DEVICE, voiceE2ee: 1, seat, again: { why, since: new Date(Date.now() - 1_000).toISOString(), muted: false, deafened: false, ...more } }, channelId);
  const give = (seat: string, channelId = "lounge") => LEAVE(new NextRequest(`${url}?seat=${seat}`, json("DELETE")), ctx({ id: "s1", channelId }));
  const refused = async (answer: Promise<Response>) => {
    const res = await answer;
    return res.status === 409 ? ((await res.json()) as { code: string; channelId?: string }) : { code: `let in (${res.status})` };
  };
  // The server remembers who left: each test is its own day, and its clock goes on
  let day = Date.parse("2027-02-01T00:00:00Z");
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: (day += 24 * 60 * 60 * 1000) }));

  it("is let back into the place that is still its own", async () => {
    await press(LAPTOP);
    for (const why of ["dropped", "removed", "moved"]) expect((await back(LAPTOP, why)).status).toBe(200);
    expect(db.voice).toHaveLength(1);
  });

  it("does not take the call from a later join of the person, in that room or another, connected this instant or not", async () => {
    await press(LAPTOP);
    await press(PHONE);
    for (const room of ["lounge", "booth"]) for (const why of ["dropped", "removed", "moved"]) expect(await refused(back(LAPTOP, why, room))).toMatchObject({ code: "elsewhere" });
    expect(db.voice[0]).toMatchObject({ channelId: "lounge", seat: PHONE });
    expect((await back(PHONE, "dropped")).status).toBe(200);
  });

  it("is told where a moderator moved the person, and keeps its place there", async () => {
    await press(LAPTOP);
    as("alice");
    await moderate("bob", { moveTo: "booth" });
    as("bob");
    expect(await refused(back(LAPTOP, "dropped"))).toMatchObject({ code: "moved", channelId: "booth" });
    expect((await back(LAPTOP, "moved", "booth")).status).toBe(200);
  });

  it("is not let back in when it was taken out", async () => {
    expect(await refused(back(LAPTOP, "removed"))).toMatchObject({ code: "ended" });
    expect(db.voice).toHaveLength(0);
  });

  it("gets a new place with the choices the person had when the old one was cleared: a muted microphone stays shut", async () => {
    expect((await back(LAPTOP, "dropped", "lounge", { muted: true })).status).toBe(200);
    expect(db.voice[0]).toMatchObject({ muted: true, deafened: false, seat: LAPTOP });
  });

  it("does not come back after the person has left on another device, and a new press of join does", async () => {
    await press(LAPTOP);
    await press(PHONE);
    vi.setSystemTime(Date.now() + 2_000);
    await give(PHONE);
    expect(db.voice).toHaveLength(0);
    const since = new Date(Date.now() - 2_000).toISOString();
    expect(await refused(back(LAPTOP, "dropped", "lounge", { since }))).toMatchObject({ code: "ended" });
    expect((await press(LAPTOP)).status).toBe(200);
  });

  it("gives up only its own place, also when the newest answer never reached it", async () => {
    await press(LAPTOP);
    await press(PHONE);
    expect((await give(LAPTOP)).status).toBe(200);
    expect(db.voice).toHaveLength(1);
    await back(PHONE, "dropped");
    await give(PHONE);
    expect(db.voice).toHaveLength(0);
  });
});

describe("leaving", () => {
  it("takes the member out, tells the clients and drops the connection on the media server", async () => {
    await join("lounge");
    events = [];
    const res = await leave("lounge");

    expect(res.status).toBe(200);
    expect(db.voice).toHaveLength(0);
    expect(events).toEqual([{ type: "voice.left", channelId: "lounge", userId: "bob", audience: null }]);
    expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob", revoke_token_ts: expect.any(Number) } })]);
  });

  it("is a success when they were not there, and tells nobody", async () => {
    const res = await leave("lounge");
    expect(res.status).toBe(200);
    expect(events).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("leaves the room only for the channel it names, and never another person's place", async () => {
    db.enter("dmitri", "lounge");
    await join("booth");
    await leave("lounge");
    expect(db.voice.map((r) => r.userId).sort()).toEqual(["bob", "dmitri"]);
  });

  it("needs a session", async () => {
    as(null);
    expect((await leave("lounge")).status).toBe(401);
  });

  it("works for a member the server no longer has, so a person can always clear their own place", async () => {
    await join("lounge");
    db.members.splice(db.members.findIndex((m) => m.userId === "bob"), 1);
    expect((await leave("lounge")).status).toBe(200);
    expect(db.voice).toHaveLength(0);
  });
});

describe("muting and deafening yourself", () => {
  beforeEach(async () => {
    await join("lounge");
    events = [];
  });

  it("needs a session, a membership and a place in this room", async () => {
    as(null);
    expect((await say("lounge", { muted: true })).status).toBe(401);
    as("dmitri");
    expect((await say("lounge", { muted: true })).status).toBe(404);
    as("bob");
    expect((await say("booth", { muted: true })).status).toBe(404);
    expect(db.voice[0].muted).toBe(false);
  });

  it("answers 400 to an empty body, to something that is not true or false, and to a body that is not JSON", async () => {
    expect((await say("lounge", {})).status).toBe(400);
    expect((await say("lounge", { muted: "yes" })).status).toBe(400);
    // Who speaks when is not told to the server, and an old page that tells it is not listened to
    expect((await say("lounge", { speaking: true })).status).toBe(400);
    const notJson = new NextRequest(url, { method: "PATCH", body: "nope", headers: { "content-type": "application/json" } });
    expect((await STATE(notJson, ctx({ id: "s1", channelId: "lounge" }))).status).toBe(400);
    expect(events).toEqual([]);
  });

  it("keeps a mute and publishes it once", async () => {
    const res = await say("lounge", { muted: true });
    expect(res.status).toBe(200);
    expect(db.voice[0].muted).toBe(true);
    expect(events).toEqual([{ type: "voice.updated", participant: expect.objectContaining({ userId: "bob", muted: true, deafened: false }), audience: null }]);

    await say("lounge", { muted: true });
    expect(events).toHaveLength(1);

    await say("lounge", { muted: false });
    expect(db.voice[0].muted).toBe(false);
    expect(events).toHaveLength(2);
  });

  it("keeps a deafen, which is its own choice and leaves the mute as it was", async () => {
    await say("lounge", { deafened: true });
    expect(db.voice[0]).toMatchObject({ deafened: true, muted: false });
    expect(events).toEqual([{ type: "voice.updated", participant: expect.objectContaining({ deafened: true, muted: false }), audience: null }]);

    await say("lounge", { muted: true });
    await say("lounge", { deafened: false });
    expect(db.voice[0]).toMatchObject({ deafened: false, muted: true });
  });

  it("does not let a mute lifted by the person undo a moderator's", async () => {
    db.members.find((m) => m.userId === "bob")!.voiceMuted = true;
    const { participant } = await (await say("lounge", { muted: false })).json();
    expect(participant).toMatchObject({ muted: false, serverMuted: true });
  });
});

describe("what an owner and a moderator may do to another member", () => {
  beforeEach(async () => {
    for (const [person, room] of [["bob", "lounge"], ["dmitri", "lounge"], ["carla", "lounge"], ["erin", "booth"]] as const) db.enter(person, room);
    events = [];
  });

  it("needs a session", async () => {
    as(null);
    expect((await moderate("bob", { muted: true })).status).toBe(401);
  });

  it("is not for a guest: refused, and nothing is changed or sent", async () => {
    as("dmitri");
    const res = await moderate("bob", { muted: true });
    expect(res.status).toBe(403);
    expect((await moderate("bob", { moveTo: "booth" })).status).toBe(403);
    expect(db.members.find((m) => m.userId === "bob")!.voiceMuted).toBe(false);
    expect(db.voice.find((r) => r.userId === "bob")!.channelId).toBe("lounge");
    expect(events).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("follows the ladder: a moderator acts on guests; on another moderator or the owner never; nobody on themselves", async () => {
    as("carla");
    expect((await moderate("bob", { muted: true })).status).toBe(200);
    expect((await moderate("erin", { muted: true })).status).toBe(403);
    expect((await moderate("alice", { muted: true })).status).toBe(403);
    expect((await moderate("carla", { muted: true })).status).toBe(403);
    expect((await moderate("erin", { moveTo: "lounge" })).status).toBe(403);

    as("alice");
    expect((await moderate("carla", { muted: true })).status).toBe(200);
    expect((await moderate("bob", { muted: true })).status).toBe(200);
    expect((await moderate("alice", { muted: true })).status).toBe(403);
  });

  it("does not reach a member of another server", async () => {
    as("alice");
    const res = await MODERATE(new NextRequest(url, json("PATCH", { muted: true })), ctx({ id: "s2", memberId: memberId("bob") }));
    expect(res.status).toBe(403);
  });

  describe("mute", () => {
    it("keeps the mute on the membership, stops what they send on the media server, and tells the clients", async () => {
      as("carla");
      const res = await moderate("bob", { muted: true });

      expect(res.status).toBe(200);
      expect(db.members.find((m) => m.userId === "bob")!.voiceMuted).toBe(true);
      expect(calls).toEqual([
        expect.objectContaining({
          action: "UpdateParticipant",
          body: { room: "lounge", identity: "bob", permission: { can_subscribe: true, can_publish: false, can_publish_data: false, can_publish_sources: [] } },
        }),
      ]);
      expect(events).toEqual([{ type: "voice.updated", participant: expect.objectContaining({ userId: "bob", serverMuted: true, muted: false }), audience: null }]);
    });

    it("calls the media server with a token of its own: signed with our key, for this room only, as an admin", async () => {
      as("carla");
      await moderate("bob", { muted: true });
      const claims = verifyJwt(SECRET, calls[0].token)!;
      expect(claims).toMatchObject({ iss: KEY, video: { roomAdmin: true, room: "lounge" } });
    });

    it("is lifted by muted: false, and the media server gets the right to publish back", async () => {
      as("carla");
      await moderate("bob", { muted: true });
      calls = [];
      events = [];
      await moderate("bob", { muted: false });

      expect(db.members.find((m) => m.userId === "bob")!.voiceMuted).toBe(false);
      expect(calls[0].body.permission).toMatchObject({ can_publish: true, can_publish_sources: ["MICROPHONE"] });
      expect(events).toEqual([{ type: "voice.updated", participant: expect.objectContaining({ serverMuted: false }), audience: null }]);
    });

    it("does not give a guest of a restricted server the right to speak when it is lifted", async () => {
      db.servers.find((s) => s.id === "s1")!.isRestricted = true;
      as("carla");
      await moderate("bob", { muted: true });
      calls = [];
      await moderate("bob", { muted: false });
      expect(calls[0].body.permission).toMatchObject({ can_publish: false });
    });

    it("also works on a member who is not in voice: it is kept for when they join, and nothing is sent", async () => {
      as("carla");
      const res = await moderate("bob", { muted: true });
      db.voice.length = 0;
      calls = [];
      events = [];
      expect(res.status).toBe(200);
      const again = await moderate("dmitri", { muted: true });
      expect(again.status).toBe(200);
      expect(db.members.find((m) => m.userId === "dmitri")!.voiceMuted).toBe(true);
      expect(calls).toEqual([]);
      expect(events).toEqual([]);
    });

    it("changes nothing when the media server does not take it (502), so a mute is never only half there", async () => {
      answers.UpdateParticipant = 500;
      as("carla");
      const res = await moderate("bob", { muted: true });
      expect(res.status).toBe(502);
      expect(db.members.find((m) => m.userId === "bob")!.voiceMuted).toBe(false);
      expect(events).toEqual([]);
    });

    it("counts a person the media server does not know yet (404) as done: their token already says what they may do", async () => {
      answers.UpdateParticipant = 404;
      as("carla");
      expect((await moderate("bob", { muted: true })).status).toBe(200);
      expect(db.members.find((m) => m.userId === "bob")!.voiceMuted).toBe(true);
    });

    it("answers 503 when voice is not set up", async () => {
      vi.stubEnv("LIVEKIT_API_KEY", "");
      as("carla");
      expect((await moderate("bob", { muted: true })).status).toBe(503);
    });
  });

  describe("move", () => {
    it("moves the member to the other voice channel, tells everyone, and tells the member's own client to connect there", async () => {
      as("carla");
      const res = await moderate("bob", { moveTo: "booth" });

      expect(res.status).toBe(200);
      expect(db.voice.find((r) => r.userId === "bob")!.channelId).toBe("booth");
      expect(events).toEqual([
        { type: "voice.joined", participant: expect.objectContaining({ userId: "bob", channelId: "booth" }), audience: null },
        { type: "voice.moved", userId: "bob", channelId: "booth" },
      ]);
      // The old room drops them; the new connection comes from their own client
      expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob", revoke_token_ts: expect.any(Number) } })]);
    });

    it("tells only the member who was moved to connect: voice.moved is for them alone", async () => {
      as("carla");
      await moderate("bob", { moveTo: "booth" });
      const moved = events.find((e) => e.type === "voice.moved")!;
      expect(isFor(moved, "bob")).toBe(true);
      expect(isFor(moved, "dmitri")).toBe(false);
      expect(isFor(moved, "carla")).toBe(false);
    });

    it("is refused for a member who is not in a voice channel (409)", async () => {
      as("carla");
      const res = await moderate("erin", { moveTo: "lounge" });
      expect(res.status).toBe(403); // a moderator cannot act on a moderator at all
      db.voice.length = 0;
      expect((await moderate("bob", { moveTo: "booth" })).status).toBe(409);
      expect(events).toEqual([]);
    });

    it("only goes to a voice channel of this server: a text channel, another server's channel and a made-up id are 404", async () => {
      as("carla");
      for (const moveTo of ["text", "other", "nowhere"]) expect((await moderate("bob", { moveTo })).status).toBe(404);
      expect(db.voice.find((r) => r.userId === "bob")!.channelId).toBe("lounge");
      expect(events).toEqual([]);
    });

    it("is no change, and says nothing, when the member is already there", async () => {
      as("carla");
      expect((await moderate("bob", { moveTo: "lounge" })).status).toBe(200);
      expect(events).toEqual([]);
      expect(calls).toEqual([]);
    });

    it("can mute and move in one request", async () => {
      as("carla");
      await moderate("bob", { muted: true, moveTo: "booth" });
      expect(db.members.find((m) => m.userId === "bob")!.voiceMuted).toBe(true);
      expect(db.voice.find((r) => r.userId === "bob")!.channelId).toBe("booth");
      expect(events.at(-2)).toEqual({ type: "voice.joined", participant: expect.objectContaining({ channelId: "booth", serverMuted: true }), audience: null });
    });
  });

  it("answers 400 to a body with nothing to do and to values of the wrong type", async () => {
    as("carla");
    expect((await moderate("bob", {})).status).toBe(400);
    expect((await moderate("bob", { muted: "yes" })).status).toBe(400);
    expect((await moderate("bob", { moveTo: 5 })).status).toBe(400);
  });
});

describe("the media server's webhook", () => {
  const webhook = (event: Record<string, unknown>, { secret = SECRET, key = KEY, body }: { secret?: string; key?: string; body?: string } = {}) => {
    const text = JSON.stringify(event);
    const signed = body ?? text;
    const token = signJwt(secret, { iss: key, exp: Math.floor(Date.now() / 1000) + 300, sha256: createHash("sha256").update(signed).digest("base64") });
    return WEBHOOK(new NextRequest(url, { method: "POST", headers: { authorization: token, "content-type": "application/webhook+json" }, body: text }));
  };
  const left = (identity = "bob", room = "lounge", joinedAt?: number) => ({
    event: "participant_left",
    room: { name: room },
    // The server writes an int64 as a string
    participant: { identity, ...(joinedAt === undefined ? {} : { joinedAt: String(Math.floor(joinedAt / 1000)) }) },
  });

  beforeEach(async () => {
    await join("lounge");
    events = [];
  });

  it("removes a person whose connection ended without them leaving, and tells the clients", async () => {
    expect((await webhook(left())).status).toBe(200);
    expect(db.voice).toHaveLength(0);
    expect(events).toEqual([{ type: "voice.left", channelId: "lounge", userId: "bob", audience: null }]);
  });

  it("refuses a call with no signature, one signed with another secret or key, and one whose body is not the signed one", async () => {
    const bare = await WEBHOOK(new NextRequest(url, { method: "POST", body: JSON.stringify(left()) }));
    expect(bare.status).toBe(401);
    expect((await webhook(left(), { secret: "another-secret-another-secret-0000" })).status).toBe(401);
    expect((await webhook(left(), { key: "someone-else" })).status).toBe(401);
    expect((await webhook(left(), { body: JSON.stringify(left("dmitri")) })).status).toBe(401);
    expect(db.voice).toHaveLength(1);
    expect(events).toEqual([]);
  });

  it("answers 503 when voice is not set up", async () => {
    vi.stubEnv("LIVEKIT_API_SECRET", "");
    expect((await webhook(left())).status).toBe(503);
  });

  it("ignores every event it has no use for", async () => {
    for (const event of ["room_started", "room_finished", "track_subscribed", "participant_metadata_changed"]) {
      expect((await webhook({ ...left(), event })).status).toBe(200);
    }
    expect(db.voice).toHaveLength(1);
  });

  it("does not remove a person from a room they are not in: their place in another room stays", async () => {
    await webhook(left("bob", "booth"));
    await webhook(left("dmitri", "lounge"));
    expect(db.voice).toEqual([expect.objectContaining({ userId: "bob", channelId: "lounge" })]);
    expect(events).toEqual([]);
  });

  it("does not let the end of an old connection remove the newer one that replaced it", async () => {
    const issued = db.voice[0].joinedAt.getTime();
    // The old connection began a minute before the token of the current one
    expect((await webhook(left("bob", "lounge", issued - 60_000))).status).toBe(200);
    expect(db.voice).toHaveLength(1);
    expect(events).toEqual([]);

    // The current one ending removes them
    await webhook(left("bob", "lounge", issued + 2_000));
    expect(db.voice).toHaveLength(0);
  });

  it("answers 200 for a person who is already gone, so the media server does not send it again", async () => {
    await leave("lounge");
    events = [];
    expect((await webhook(left())).status).toBe(200);
    expect(events).toEqual([]);
  });
});

describe("when a member is kicked, banned or timed out", () => {
  beforeEach(() => {
    db.enter("bob", "lounge");
    db.enter("dmitri", "booth");
    events = [];
    as("carla");
  });

  const dropped = () => events.filter((e) => e.type === "voice.left");

  it("a kick takes them out of voice and drops their connection", async () => {
    const res = await KICK(new NextRequest(url, json("DELETE", {})), ctx({ id: "s1", memberId: memberId("bob") }));
    expect(res.status).toBe(200);
    expect(db.voice.map((r) => r.userId)).toEqual(["dmitri"]);
    expect(dropped()).toEqual([{ type: "voice.left", channelId: "lounge", userId: "bob", audience: null }]);
    expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob", revoke_token_ts: expect.any(Number) } })]);
  });

  it("a ban does the same", async () => {
    const res = await BAN(new NextRequest(url, json("POST", { reason: "Spam" })), ctx({ id: "s1", memberId: memberId("bob") }));
    expect(res.status).toBe(200);
    expect(db.voice.map((r) => r.userId)).toEqual(["dmitri"]);
    expect(dropped()).toHaveLength(1);
  });

  it("a timeout does the same, and the join route then refuses them until it ends", async () => {
    const res = await TIME_OUT(new NextRequest(url, json("PUT", { durationSeconds: 600, reason: "Cool off" })), ctx({ id: "s1", memberId: memberId("bob") }));
    expect(res.status).toBe(200);
    expect(db.voice.map((r) => r.userId)).toEqual(["dmitri"]);
    expect(dropped()).toEqual([{ type: "voice.left", channelId: "lounge", userId: "bob", audience: null }]);

    as("bob");
    expect((await join("lounge")).status).toBe(403);
  });

  it("is not held up by the media server being down: the kick still succeeds and the row is gone", async () => {
    answers.RemoveParticipant = 500;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await KICK(new NextRequest(url, json("DELETE", {})), ctx({ id: "s1", memberId: memberId("bob") }));
    expect(res.status).toBe(200);
    expect(db.voice.map((r) => r.userId)).toEqual(["dmitri"]);
    spy.mockRestore();
  });
});

describe("the calls that run when a version that encrypts them takes over", () => {
  /** What the media server has: the people of each open room, with the device their token named, or none. */
  let rooms: Record<string, Record<string, string | undefined>>;
  let up: boolean;
  beforeEach(() => {
    up = true;
    rooms = { lounge: { bob: undefined, dmitri: deviceOf("dmitri"), carla: "" }, other: { alice: undefined }, "somebody-elses": { guest: undefined } };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const action = String(input).split("/").pop()!;
      const body = JSON.parse(String(init!.body));
      if (!up) return new Response("{}", { status: 503 });
      if (action === "ListRooms") return new Response(JSON.stringify({ rooms: Object.keys(rooms).map((name) => ({ name })) }));
      if (action === "ListParticipants") return new Response(JSON.stringify({ participants: Object.entries(rooms[body.room]).map(([identity, metadata]) => ({ sid: `PA_${identity}`, identity, metadata })) }));
      calls.push({ action, body, token: "" });
      return new Response("{}");
    });
    db.enter("bob", "lounge");
    db.enter("dmitri", "lounge");
    db.enter("alice", "other");
    events = [];
  });
  const removed = () => calls.map((c) => [c.action, c.body.room, c.body.identity]);

  it("end for everybody who was let in without a device, on the list or not, and go on for an encrypted one", async () => {
    await endUnencryptedCalls();
    expect(removed()).toEqual([
      ["RemoveParticipant", "lounge", "bob"],
      ["RemoveParticipant", "lounge", "carla"],
      ["RemoveParticipant", "other", "alice"],
    ]);
    expect(db.voice.map((row) => row.userId)).toEqual(["dmitri"]);
    expect(events).toEqual([{ type: "voice.left", channelId: "lounge", userId: "bob", audience: null }]);
  });

  it("end for the others also when one of them cannot be ended, and that one is tried again", async () => {
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let stuck = true;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      stuck && String(input).endsWith("RemoveParticipant") && JSON.parse(String(init!.body)).identity === "bob" ? new Response("{}", { status: 500 }) : answer(input, init),
    );
    await expect(endUnencryptedCalls()).rejects.toThrow("1 unencrypted");
    expect(removed().map(([, , who]) => who)).toEqual(["carla", "alice"]);

    [calls, stuck] = [[], false];
    await endUnencryptedCalls();
    expect(removed().map(([, , who]) => who)).toContain("bob");
  });

  it("end again at no later start: there is nobody left without a device", async () => {
    rooms = { lounge: { dmitri: deviceOf("dmitri") } };
    await endUnencryptedCalls();
    expect(removed()).toEqual([]);
    expect(db.voice).toHaveLength(3);
  });

  it("end once the media server answers, when it did not at the start", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    up = false;
    startUnencryptedCallsEnd();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(removed()).toEqual([]);
    up = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(removed()).toHaveLength(3);

    // The version before runs beside this one for a moment, and lets somebody in after the first look
    [calls, rooms] = [[], { booth: { erin: undefined } }];
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(removed()).toEqual([["RemoveParticipant", "booth", "erin"]]);
    [calls, rooms] = [[], { booth: { carla: undefined } }];
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(removed()).toEqual([["RemoveParticipant", "booth", "carla"]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("are looked for when the process starts", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/instrumentation.ts", "utf8")).toContain("startUnencryptedCallsEnd();");
  });

  it("are nothing to do where voice is not set up", async () => {
    vi.stubEnv("LIVEKIT_URL", "");
    await endUnencryptedCalls();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("a call is end-to-end encrypted, always", () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";

  const joinAs = (deviceId: string, channelId = "lounge") => joinWith({ deviceId, voiceE2ee: 1 }, channelId);

  /** Nothing was written, sent or said to the media server, and no token was handed out. */
  const refused = async (res: Response, code?: string) => {
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe(code);
    expect(body).not.toHaveProperty("token");
    expect(db.voice).toHaveLength(0);
    expect(events).toEqual([]);
    expect(calls).toEqual([]);
  };

  it("lets a device of the server's group in and names it in the token's metadata", async () => {
    const res = await joinAs(DEVICE);
    expect(res.status).toBe(200);
    const claims = verifyJwt(SECRET, (await res.json()).token)!;
    expect(claims).toMatchObject({ sub: "bob", metadata: DEVICE });
    expect(claims.video).not.toHaveProperty("canUpdateOwnMetadata");
    expect(db.voice).toEqual([expect.objectContaining({ userId: "bob", channelId: "lounge" })]);
  });

  it("refuses a join with no body, as an old client sends it", async () => {
    await refused(await joinWith(undefined), "end_to_end_required");
  });

  it("refuses a join with no deviceId, a device id that is none, or no version of the call encryption", async () => {
    for (const body of [{ voiceE2ee: 1 }, { deviceId: "phone", voiceE2ee: 1 }, { deviceId: DEVICE }, { deviceId: DEVICE, voiceE2ee: 2 }]) {
      await refused(await joinWith(body), "end_to_end_required");
    }
  });

  it("refuses another person's device, even one that is in the group", async () => {
    db.addDevice(OTHER, "dmitri");
    db.addToGroup(OTHER, "dmitri", "s1");
    await refused(await joinAs(OTHER), "device_not_in_group");
  });

  it("refuses a revoked device", async () => {
    db.devices.find((d) => d.id === DEVICE)!.revokedAt = new Date();
    await refused(await joinAs(DEVICE), "device_not_in_group");
  });

  it("refuses a device that is not in the server's own open group", async () => {
    db.addDevice(OTHER, "bob");
    await refused(await joinAs(OTHER), "device_not_in_group");
    db.addToGroup(OTHER, "bob", "s2");
    db.addToGroup(OTHER, "bob", "s1", { channelId: "text" });
    db.addToGroup(OTHER, "bob", "s1", { closedAt: new Date() });
    await refused(await joinAs(OTHER), "device_not_in_group");
  });

  it("refuses a private voice channel, also to the owner who reads it; to a person who does not it stays missing", async () => {
    db.addChannel("vault", "s1", "VOICE", true);
    expect((await joinAs(DEVICE, "vault")).status).toBe(404);

    as("alice");
    db.addDevice(OTHER, "alice");
    db.addToGroup(OTHER, "alice", "s1");
    const res = await joinAs(OTHER, "vault");
    await refused(res);
  });

  describe("a person who is not on the list", () => {
    const hook = (event: string, identity: string, room = "lounge", participant: Record<string, unknown> = {}) => {
      const body = JSON.stringify({ event, room: { name: room }, participant: { identity, metadata: DEVICE, ...participant } });
      const token = signJwt(SECRET, { iss: KEY, exp: Math.floor(Date.now() / 1000) + 60, sha256: createHash("sha256").update(body).digest("base64") });
      return WEBHOOK(new NextRequest(url, { method: "POST", headers: { authorization: token }, body }));
    };

    it("is removed when they connect with the token of a join they have left", async () => {
      const { token } = await (await joinAs(DEVICE)).json();
      const claims = verifyJwt(SECRET, token)! as { nbf: number; exp: number };
      expect(claims.exp - claims.nbf).toBe(60);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 5_000);
      await leave("lounge");
      // The leave makes the token useless, as far as the media server holds to it
      const [gone] = calls;
      expect(gone).toMatchObject({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob", revoke_token_ts: expect.any(Number) } });
      expect(gone.body.revoke_token_ts).toBeGreaterThan(claims.nbf);

      calls = [];
      expect((await hook("participant_joined", "bob")).status).toBe(200);
      expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob", revoke_token_ts: Math.floor(Date.now() / 1000) } })]);
    });

    it("is removed from a room they are not in, though they are in another, and one who is on the list stays", async () => {
      await joinAs(DEVICE);
      expect((await hook("participant_joined", "bob")).status).toBe(200);
      expect(calls).toEqual([]);
      await hook("participant_joined", "bob", "booth");
      expect(calls).toEqual([expect.objectContaining({ body: expect.objectContaining({ room: "booth", identity: "bob" }) })]);
      expect(db.voice).toHaveLength(1);
    });

    it("is also whoever connects with a token that names no device, from before calls were encrypted", async () => {
      await joinAs(DEVICE);
      await hook("participant_joined", "bob", "lounge", { metadata: "" });
      expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: expect.objectContaining({ room: "lounge", identity: "bob" }) })]);
    });

    describe("after a second connection with the same token", () => {
      /** Who the media server has in the room: a connection's own id, or null. Two in a list are the answers to two questions. */
      let inRoom: (string | null)[];
      const left = (sid: string, over: Record<string, unknown> = {}) => hook("participant_left", "bob", "lounge", { sid, ...over });
      const removals = () => calls.filter((c) => c.action === "RemoveParticipant");
      beforeEach(async () => {
        await joinAs(DEVICE);
        await hook("participant_joined", "bob", "lounge", { sid: "PA_1" });
        [events, calls] = [[], []];
        vi.mocked(fetch).mockImplementation(async (input, init) => {
          const action = String(input).split("/").pop()!;
          calls.push({ action, body: JSON.parse(String(init!.body)), token: "" });
          if (action !== "GetParticipant") return new Response("{}");
          const sid = inRoom.length > 1 ? inRoom.shift()! : inRoom[0];
          return sid ? new Response(JSON.stringify({ sid, identity: "bob", metadata: DEVICE })) : new Response("{}", { status: 404 });
        });
      });

      it("the end of the first leaves the row the second stands on, in whichever order the media server tells of them", async () => {
        inRoom = ["PA_2"];
        await hook("participant_joined", "bob", "lounge", { sid: "PA_2" });
        await left("PA_1");
        expect(db.voice).toHaveLength(1);
        expect(events).toEqual([]);

        // The end first, before the media server has the second in the room: it says that the second took its place
        inRoom = [null];
        await left("PA_2", { disconnectReason: "DUPLICATE_IDENTITY" });
        await hook("participant_joined", "bob", "lounge", { sid: "PA_3" });
        expect(db.voice).toHaveLength(1);
        expect(removals()).toEqual([]);
      });

      it("the end of the last takes them off the list, also while the media server still has that very connection", async () => {
        inRoom = ["PA_1"];
        await left("PA_1");
        expect(db.voice).toHaveLength(0);
        expect(types()).toEqual(["voice.left"]);
        expect(removals()).toEqual([]);
      });

      it("whoever connects at the moment the row goes is removed with it: nobody is in the call and off the list", async () => {
        inRoom = [null, "PA_2"];
        await left("PA_1");
        expect(db.voice).toHaveLength(0);
        expect(removals()).toHaveLength(1);
      });

      it("a media server that cannot say who is there is asked again: nothing is deleted on a guess", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 500 }));
        expect((await left("PA_1")).status).toBe(500);
        expect(db.voice).toHaveLength(1);
      });
    });

    it("answers 500 when the removal fails, so the media server says it again", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      answers.RemoveParticipant = 500;
      expect((await hook("participant_joined", "bob")).status).toBe(500);
    });

  });

  describe("a move into a private voice channel", () => {
    beforeEach(async () => {
      db.addChannel("vault", "s1", "VOICE", true);
      await joinAs(DEVICE);
      events = [];
    });
    const unmoved = () => {
      expect(db.voice.map((r) => r.channelId)).toEqual(["lounge"]);
      expect(db.members.find((m) => m.userId === "bob")!.voiceMuted).toBe(false);
      expect(events).toEqual([]);
      expect(calls).toEqual([]);
    };

    it("is refused to an owner and a moderator, with nothing of the request done", async () => {
      for (const mover of ["alice", "carla"]) {
        as(mover);
        const res = await moderate("bob", { muted: true, moveTo: "vault" });
        expect(res.status).toBe(409);
        expect((await res.json()).error).toContain("private channels");
        unmoved();
      }
    });

    it("says nothing of a channel the mover may not read", async () => {
      // With the encryption on, no role reads a private channel
      vi.stubEnv("E2EE_ENABLED", "true");
      as("carla");
      const res = await moderate("bob", { moveTo: "vault" });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(await (await moderate("bob", { moveTo: "nowhere" })).json());
      unmoved();
    });

    it("is no bar to a move into a public one", async () => {
      as("carla");
      expect((await moderate("bob", { moveTo: "booth" })).status).toBe(200);
      expect(db.voice[0].channelId).toBe("booth");
    });
  });

  describe("a device that is revoked", () => {
    /** The media server says which device bob is connected with, or fails. */
    const connectedWith = (metadata: string | null) =>
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const action = String(input).split("/").pop()!;
        calls.push({ action, body: JSON.parse(String(init!.body)), token: "" });
        if (action !== "GetParticipant") return new Response("{}");
        return metadata === null ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ identity: "bob", metadata }));
      });
    beforeEach(async () => {
      await joinAs(DEVICE);
      events = [];
    });

    it.each([["it is the one in the call", DEVICE], ["the media server does not say which one is", null]])("ends the call when %s", async (_when, metadata) => {
      connectedWith(metadata);
      await dropVoiceOfDevice("bob", DEVICE);
      expect(db.voice).toHaveLength(0);
      expect(types()).toEqual(["voice.left"]);
      expect(calls.map((c) => c.action)).toEqual(["GetParticipant", "RemoveParticipant"]);
    });

    it("leaves the call of the person's other device alone, and asks nothing when they are in none", async () => {
      connectedWith(OTHER);
      await dropVoiceOfDevice("bob", DEVICE);
      expect(db.voice).toHaveLength(1);
      expect(events).toEqual([]);
      calls = [];
      await dropVoiceOfDevice("dmitri", DEVICE);
      expect(calls).toEqual([]);
    });

  });

  describe("the media server's report of a published track", () => {
    const published = (track: Record<string, unknown> | undefined) => {
      const body = JSON.stringify({ event: "track_published", room: { name: "lounge" }, participant: { identity: "bob" }, track });
      const token = signJwt(SECRET, { iss: KEY, exp: Math.floor(Date.now() / 1000) + 60, sha256: createHash("sha256").update(body).digest("base64") });
      return WEBHOOK(new NextRequest(url, { method: "POST", headers: { authorization: token, "content-type": "application/webhook+json" }, body }));
    };

    beforeEach(() => db.enter("bob", "lounge"));

    it.each([
      ["no encryption, which protobuf JSON leaves out", { sid: "TR_1", source: "MICROPHONE" }],
      ["NONE", { sid: "TR_1", encryption: "NONE" }],
      ["another kind of encryption", { sid: "TR_1", encryption: "CUSTOM" }],
      ["no track at all", undefined],
    ])("removes the publisher of a plaintext track: %s", async (_name, track) => {
      expect((await published(track)).status).toBe(200);
      expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: expect.objectContaining({ room: "lounge", identity: "bob" }) })]);
    });

    it("leaves the publisher of an encrypted track alone", async () => {
      expect((await published({ sid: "TR_1", encryption: "GCM" })).status).toBe(200);
      expect(calls).toEqual([]);
    });

    it("answers 500 when the removal fails, so the media server sends the event again", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      answers.RemoveParticipant = 500;
      expect((await published({ sid: "TR_1" })).status).toBe(500);
    });

  });
});

describe("a suspended account", () => {
  const suspend = (userId: string, until: Date | null = null) => Object.assign(db.users.find((u) => u.id === userId)!, { suspendedAt: new Date(), suspendedUntil: until });
  const removals = () => calls.filter((c) => c.action === "RemoveParticipant").map((c) => c.body.identity);

  it("is taken out of its call, and the call goes on for the others", async () => {
    db.enter("bob", "lounge");
    db.enter("dmitri", "lounge");
    suspend("bob");
    await endSuspendedConnections();
    expect(new Set(removals())).toEqual(new Set(["bob"]));
    expect(db.voice.map((v) => v.userId)).toEqual(["dmitri"]);
    expect(events).toMatchObject([{ type: "voice.left", userId: "bob", channelId: "lounge" }]);
  });

  it("is tried again while the media server does not answer, and stays on the list until it is out", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.enter("bob", "lounge");
    suspend("bob");
    answers.RemoveParticipant = 500;
    await endSuspendedConnections();
    expect(db.voice).toHaveLength(1);
    answers.RemoveParticipant = 200;
    await endSuspendedConnections();
    expect(db.voice).toHaveLength(0);
  });

  it("is left alone once the end has passed", async () => {
    db.enter("bob", "lounge");
    suspend("bob", new Date(Date.now() - 1));
    await endSuspendedConnections();
    expect(removals()).toEqual([]);
  });

  it("that owns the server leaves it open to the others: they join its calls as before", async () => {
    suspend("alice");
    await endSuspendedConnections();
    as("bob");
    expect((await join("lounge")).status).toBe(200);
  });
});
