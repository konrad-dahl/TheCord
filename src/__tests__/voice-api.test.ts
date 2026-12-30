// @vitest-environment node
// Voice through the real routes over an in-memory database (fake-voice-db.ts), with the real rbac.ts under them: who may
// join and with what right to speak, leaving, muting and deafening yourself, the speaking signal, what an owner and a
// moderator may do to another member (mute, move) and the ladder that limits it, the media server's webhook, and the
// clean-up when a member is kicked, banned or timed out. The media server is a stub of fetch that records the calls.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFor, subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { resetSpeaking } from "@/lib/voice/speaking";
import { verifyJwt } from "@/lib/voice/livekit";
import { dropVoiceOfDevice } from "@/lib/voice-db";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeVoiceDb } = await import("./fake-voice-db");
  return { db: createFakeVoiceDb(), session: { userId: null as string | null } };
});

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

const join = (channelId: string, serverId = "s1") => JOIN(new NextRequest(url, json("POST")), ctx({ id: serverId, channelId }));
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
  resetSpeaking();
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
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);

  calls = [];
  answers = {};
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
    const res = await LIST(new NextRequest(url), ctx({ id: "s1" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.available).toBe(true);
    expect(body.participants.map((p: { userId: string }) => p.userId)).toEqual(["dmitri", "carla", "bob"]);
    expect(body.participants[1]).toMatchObject({ userId: "carla", channelId: "booth", memberId: "member-carla-s1", role: "MODERATOR", muted: false, deafened: false, serverMuted: false });
    expect(JSON.stringify(body)).not.toContain("@example.test");
  });

  it("says when voice is not set up", async () => {
    vi.stubEnv("LIVEKIT_API_SECRET", "");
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
    expect((claims.exp as number) - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(600);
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
    expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob" } })]);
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

describe("leaving", () => {
  it("takes the member out, tells the clients and drops the connection on the media server", async () => {
    await join("lounge");
    events = [];
    const res = await leave("lounge");

    expect(res.status).toBe(200);
    expect(db.voice).toHaveLength(0);
    expect(events).toEqual([{ type: "voice.left", channelId: "lounge", userId: "bob", audience: null }]);
    expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob" } })]);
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

describe("speaking", () => {
  beforeEach(async () => {
    await join("lounge");
    events = [];
  });

  it("is published when it starts and when it stops, and is not stored", async () => {
    expect((await say("lounge", { speaking: true })).status).toBe(200);
    expect(events).toEqual([{ type: "voice.speaking", channelId: "lounge", userId: "bob", speaking: true, audience: null }]);
    expect(db.voice[0]).not.toHaveProperty("speaking");

    await say("lounge", { speaking: false });
    expect(events.at(-1)).toEqual({ type: "voice.speaking", channelId: "lounge", userId: "bob", speaking: false, audience: null });
  });

  it("says nothing new when the state has not changed", async () => {
    await say("lounge", { speaking: true });
    await say("lounge", { speaking: true });
    await say("lounge", { speaking: false });
    await say("lounge", { speaking: false });
    expect(types()).toEqual(["voice.speaking", "voice.speaking"]);
  });

  it("is only about the person who says it: nobody else's speaking can be set", async () => {
    as("dmitri");
    expect((await say("lounge", { speaking: true })).status).toBe(404);
    expect(events).toEqual([]);
  });

  it("is never heard from a closed microphone: muted, deafened or muted by a moderator", async () => {
    await say("lounge", { muted: true });
    events = [];
    expect((await say("lounge", { speaking: true })).status).toBe(200);
    expect(events).toEqual([]);

    await say("lounge", { muted: false, deafened: true });
    events = [];
    await say("lounge", { speaking: true });
    expect(events).toEqual([]);

    await say("lounge", { deafened: false });
    db.members.find((m) => m.userId === "bob")!.voiceMuted = true;
    events = [];
    await say("lounge", { speaking: true });
    expect(events).toEqual([]);
  });

  it("ends the moment the microphone closes", async () => {
    await say("lounge", { speaking: true });
    events = [];
    await say("lounge", { muted: true });
    expect(events).toEqual([
      { type: "voice.updated", participant: expect.objectContaining({ muted: true }), audience: null },
      { type: "voice.speaking", channelId: "lounge", userId: "bob", speaking: false, audience: null },
    ]);
  });

  it("ends when the person leaves, so a ring cannot stay on someone who is gone", async () => {
    await say("lounge", { speaking: true });
    await leave("lounge");
    await join("lounge");
    events = [];
    // They start again from not speaking: this is a change, and goes out
    await say("lounge", { speaking: true });
    expect(events).toEqual([{ type: "voice.speaking", channelId: "lounge", userId: "bob", speaking: true, audience: null }]);
  });

  it("holds back a start that comes too soon after the last one, with Retry-After, and never holds back a stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    await say("lounge", { speaking: true });
    await say("lounge", { speaking: false });
    events = [];

    const early = await say("lounge", { speaking: true });
    expect(early.status).toBe(429);
    expect(early.headers.get("Retry-After")).toBe("1");
    expect(events).toEqual([]);

    vi.setSystemTime(new Date("2026-12-15T10:00:00.300Z"));
    expect((await say("lounge", { speaking: true })).status).toBe(200);
    expect((await say("lounge", { speaking: false })).status).toBe(200);
    expect(events.map((e) => (e as { speaking: boolean }).speaking)).toEqual([true, false]);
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

    it("ends the speaking of the person muted", async () => {
      as("bob");
      await say("lounge", { speaking: true });
      as("carla");
      events = [];
      await moderate("bob", { muted: true });
      expect(events.at(-1)).toEqual({ type: "voice.speaking", channelId: "lounge", userId: "bob", speaking: false, audience: null });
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
      expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob" } })]);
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

  it("ignores every event but a participant leaving", async () => {
    for (const event of ["participant_joined", "room_started", "room_finished", "track_published"]) {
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
    expect(calls).toEqual([expect.objectContaining({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob" } })]);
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

describe("with end-to-end encrypted calls switched on", () => {
  const DEVICE = "11111111-1111-4111-8111-111111111111";
  const OTHER = "22222222-2222-4222-8222-222222222222";

  const joinWith = (body: unknown, channelId = "lounge") => JOIN(new NextRequest(url, json("POST", body)), ctx({ id: "s1", channelId }));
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

  beforeEach(() => {
    vi.stubEnv("VOICE_E2EE_ENABLED", "true");
    db.addDevice(DEVICE, "bob");
    db.addToGroup(DEVICE, "bob", "s1");
  });

  it("lets a device of the server's group in and names it in the token's metadata", async () => {
    const res = await joinAs(DEVICE);
    expect(res.status).toBe(200);
    const claims = verifyJwt(SECRET, (await res.json()).token)!;
    expect(claims).toMatchObject({ sub: "bob", metadata: DEVICE });
    expect(claims.video).not.toHaveProperty("canUpdateOwnMetadata");
    expect(db.voice).toEqual([expect.objectContaining({ userId: "bob", channelId: "lounge" })]);
  });

  it("refuses a join with no body, as an old client sends it", async () => {
    await refused(await join("lounge"), "end_to_end_required");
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

    vi.stubEnv("VOICE_E2EE_ENABLED", "");
    expect((await join("vault")).status).toBe(200);
  });

  it("stays off for any value but true, with no metadata in the token", async () => {
    vi.stubEnv("VOICE_E2EE_ENABLED", "1");
    const res = await join("lounge");
    expect(res.status).toBe(200);
    expect(verifyJwt(SECRET, (await res.json()).token)).not.toHaveProperty("metadata");
  });

  it("ignores the speaking signal: the server is not told who speaks", async () => {
    await joinAs(DEVICE);
    events = [];
    expect((await say("lounge", { speaking: true })).status).toBe(200);
    expect((await say("lounge", { speaking: false })).status).toBe(200);
    await say("lounge", { muted: true });
    expect(types()).toEqual(["voice.updated"]);
  });

  describe("a person who is not on the list", () => {
    const hook = (event: string, identity: string, room = "lounge") => {
      const body = JSON.stringify({ event, room: { name: room }, participant: { identity } });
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
      expect(gone).toMatchObject({ action: "RemoveParticipant", body: { room: "lounge", identity: "bob" } });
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

    it("answers 500 when the removal fails, so the media server says it again", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      answers.RemoveParticipant = 500;
      expect((await hook("participant_joined", "bob")).status).toBe(500);
    });

    it("is let be while the switch is off, and a leave then says nothing of tokens", async () => {
      vi.stubEnv("VOICE_E2EE_ENABLED", "");
      const { token } = await (await join("lounge")).json();
      const claims = verifyJwt(SECRET, token)! as { nbf: number; exp: number };
      expect(claims.exp - claims.nbf).toBe(600);
      await leave("lounge");
      expect(calls.map((c) => c.body)).toEqual([{ room: "lounge", identity: "bob" }]);
      calls = [];
      expect((await hook("participant_joined", "bob")).status).toBe(200);
      expect(calls).toEqual([]);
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

    it("goes through while the switch is off, and a public one always does", async () => {
      as("carla");
      expect((await moderate("bob", { moveTo: "booth" })).status).toBe(200);
      vi.stubEnv("VOICE_E2EE_ENABLED", "");
      expect((await moderate("bob", { moveTo: "vault" })).status).toBe(200);
      expect(db.voice[0].channelId).toBe("vault");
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

    it("ends no call while the switch is off: no device is named then", async () => {
      vi.stubEnv("VOICE_E2EE_ENABLED", "");
      await dropVoiceOfDevice("bob", DEVICE);
      expect(db.voice).toHaveLength(1);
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

    it("does nothing while the switch is off", async () => {
      vi.stubEnv("VOICE_E2EE_ENABLED", "");
      expect((await published({ sid: "TR_1" })).status).toBe(200);
      expect(calls).toEqual([]);
      expect(db.voice).toHaveLength(1);
    });
  });
});
