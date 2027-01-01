// @vitest-environment node
// The look for people who are on the list of a call and not in it, as the running app does it, over the in-memory database of the
// voice routes and a media server that is a stub of fetch. Who goes, when, and above all who stays: somebody with a fresh token,
// somebody who comes back or moves during a look, and everybody while the media server gives no real answer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";

const { db } = await vi.hoisted(async () => {
  const { createFakeVoiceDb } = await import("./fake-voice-db");
  return { db: createFakeVoiceDb() };
});
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { JOIN_TOKEN_TTL_SECONDS } from "@/lib/voice/livekit";
import { LOOKS_MISSED, startVoiceWatch, takeOutTheGone, VOICE_LOOK_MS } from "@/lib/voice-watch";

const globalState = globalThis as unknown as { thecordVoiceWatch?: ReturnType<typeof setInterval> };

/** Who the media server has in each room, each with the id of their connection. A room that is not there is not open. */
let rooms: Record<string, Record<string, string>>;
/** What the media server answers instead, when it does not answer as it should. */
let broken: (() => Response | Promise<Response>) | null;
/** Runs when the media server is asked who is in a room, after it has made its answer. */
let during: (() => void) | null;
let asked: string[];
let events: RealtimeEvent[];
let stop: () => void;

const look = (times = 1) => vi.advanceTimersByTimeAsync(times * VOICE_LOOK_MS);
const listed = () => db.voice.map((row) => row.userId).sort();
const rowOf = (userId: string) => db.voice.find((row) => row.userId === userId)!;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  db.reset();
  db.addServer("s1", "alice");
  db.addChannel("lounge", "s1", "VOICE");
  db.addChannel("booth", "s1", "VOICE");
  for (const name of ["alice", "bob"]) {
    db.addUser(name);
    db.join(name, "s1");
    db.enter(name, "lounge");
  }
  for (const [name, value] of Object.entries({ LIVEKIT_URL: "wss://voice.example.test", LIVEKIT_API_KEY: "key", LIVEKIT_API_SECRET: "secret" })) vi.stubEnv(name, value);
  rooms = { lounge: { alice: "PA_a", bob: "PA_b" } };
  [broken, during, asked, events] = [null, null, [], []];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: { body: string }) => {
      const action = String(input).split("/").pop()!;
      const { room, identity } = JSON.parse(init.body);
      asked.push(action);
      if (broken) return broken();
      const people = rooms[room] ?? {};
      if (action === "ListParticipants") {
        const answer = json({ participants: Object.entries(people).map(([who, sid]) => ({ sid, identity: who })) });
        during?.();
        return answer;
      }
      if (action === "GetParticipant") return people[identity] ? json({ sid: people[identity], identity }) : json({ code: "not_found" }, 404);
      if (action === "RemoveParticipant") delete people[identity];
      return json({});
    }),
  );
  stop = subscribe("s1", (event) => events.push(event));
  vi.spyOn(console, "error").mockImplementation(() => {});
  startVoiceWatch();
  await look();
  asked = [];
});
afterEach(() => {
  clearInterval(globalState.thecordVoiceWatch);
  globalState.thecordVoiceWatch = undefined;
  stop();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the look for people who are no longer in their call", () => {
  it("takes out the one who is gone after a restart of the media server, tells the clients as the webhook does, and leaves the other", async () => {
    // The restart: nobody is connected, then Alice's client comes back and Bob's is closed
    rooms = {};
    await look(2);
    rooms = { lounge: { alice: "PA_a2" } };
    await look(LOOKS_MISSED - 3);
    expect(listed()).toEqual(["alice", "bob"]);
    await look();
    expect(listed()).toEqual(["alice"]);
    expect(events).toEqual([{ type: "voice.left", channelId: "lounge", userId: "bob", audience: null }]);
    await look(LOOKS_MISSED * 2);
    expect(listed()).toEqual(["alice"]);
    expect(events).toHaveLength(1);
  });

  it("is done well within two minutes", () => {
    expect((LOOKS_MISSED + 1) * VOICE_LOOK_MS).toBeLessThan(100_000);
  });

  it("takes out nobody whose token is still good: from the first look that misses them it takes longer than a token lives", async () => {
    expect((LOOKS_MISSED - 1) * VOICE_LOOK_MS).toBeGreaterThan(JOIN_TOKEN_TTL_SECONDS * 1000);
    db.enter("carla", "lounge", { joinedAt: new Date() });
    await vi.advanceTimersByTimeAsync(JOIN_TOKEN_TTL_SECONDS * 1000 + VOICE_LOOK_MS - 1);
    expect(listed()).toContain("carla");
    rooms.lounge.carla = "PA_c";
    await look(LOOKS_MISSED);
    expect(listed()).toContain("carla");
  });

  it("gives a person who asks for a new token the whole time again", async () => {
    delete rooms.lounge.bob;
    await look(LOOKS_MISSED - 1);
    rowOf("bob").joinedAt = new Date();
    await look(LOOKS_MISSED - 1);
    expect(listed()).toContain("bob");
    await look();
    expect(listed()).not.toContain("bob");
  });

  it("starts again for a person one look has seen", async () => {
    delete rooms.lounge.bob;
    await look(LOOKS_MISSED - 1);
    rooms.lounge.bob = "PA_b2";
    await look();
    delete rooms.lounge.bob;
    await look(LOOKS_MISSED - 1);
    expect(listed()).toContain("bob");
  });

  it.each([
    ["joins again", () => void (rowOf("bob").joinedAt = new Date())],
    ["is moved to another room", () => void Object.assign(rowOf("bob"), { channelId: "booth", joinedAt: new Date() })],
    ["is in another room by the same time", () => void (rowOf("bob").channelId = "booth")],
  ])("leaves a person who %s while the last look is being made", async (_what, change) => {
    delete rooms.lounge.bob;
    await look(LOOKS_MISSED - 1);
    during = change;
    await look();
    expect(listed()).toContain("bob");
    expect(events).toEqual([]);
  });

  it("removes from the call whoever connects at the moment their row goes, so nobody is in it and off the list", async () => {
    delete rooms.lounge.bob;
    await look(LOOKS_MISSED - 1);
    during = () => void (rooms.lounge.bob = "PA_b2");
    await look();
    expect(listed()).toEqual(["alice"]);
    expect(rooms.lounge).toEqual({ alice: "PA_a" });
  });

  it("leaves in the call whoever has joined again in that moment", async () => {
    delete rooms.lounge.bob;
    await look(LOOKS_MISSED - 1);
    const { deleteMany } = db.prisma.voiceParticipant;
    const real = deleteMany.getMockImplementation()!;
    deleteMany.mockImplementationOnce(async (args) => {
      const answer = await real(args);
      db.enter("bob", "lounge", { joinedAt: new Date() });
      rooms.lounge.bob = "PA_b2";
      return answer;
    });
    await look();
    expect(listed()).toEqual(["alice", "bob"]);
    expect(asked).not.toContain("RemoveParticipant");
  });

  it.each([
    ["does not answer", () => Promise.reject(new TypeError("fetch failed"))],
    ["answers with an error", () => json({ code: "internal" }, 500)],
    ["answers that there is no such address", () => json({ code: "bad_route" }, 404)],
    ["answers with a page", () => new Response("<html>", { status: 200 })],
    ["answers without a list", () => json({})],
  ])("removes nobody while the media server %s, and gives everybody the whole time when it is back", async (_what, answer) => {
    rooms = {};
    await look(LOOKS_MISSED - 1);
    broken = answer;
    await look(LOOKS_MISSED * 2);
    expect(listed()).toEqual(["alice", "bob"]);
    expect(console.error).toHaveBeenCalled();
    broken = null;
    await look(LOOKS_MISSED - 1);
    expect(listed()).toEqual(["alice", "bob"]);
    rooms = { lounge: { alice: "PA_a2" } };
    await look();
    expect(listed()).toEqual(["alice"]);
  });

  it("goes on with the other rooms when one of them cannot be asked about", async () => {
    db.enter("dev", "booth");
    const real = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => (JSON.parse(String(init!.body)).room === "lounge" ? json({}, 500) : real(input, init)));
    rooms = {};
    await look(LOOKS_MISSED);
    expect(listed()).toEqual(["alice", "bob"]);
  });

  it("asks the media server nothing while nobody is in a call, and once a room when somebody is", async () => {
    await look();
    expect(asked).toEqual(["ListParticipants"]);
    db.voice.length = 0;
    asked = [];
    await look(20);
    expect(asked).toEqual([]);
  });

  it("does nothing where voice is not set up", async () => {
    vi.stubEnv("LIVEKIT_URL", "");
    rooms = {};
    await look(LOOKS_MISSED * 2);
    expect(listed()).toEqual(["alice", "bob"]);
    expect(asked).toEqual([]);
  });

  it("tells the clients once when two versions of the app look side by side", async () => {
    delete rooms.lounge.bob;
    await look(LOOKS_MISSED - 1);
    // The other version takes the same row out between this one's question and its delete
    during = () => void db.voice.splice(db.voice.indexOf(rowOf("bob")), 1);
    await look();
    expect(listed()).toEqual(["alice"]);
    expect(events).toEqual([]);
    expect(asked).not.toContain("RemoveParticipant");
  });

  it("gives everybody the whole time after a start of the app", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/voice-watch");
    rooms = {};
    clearInterval(globalState.thecordVoiceWatch);
    for (let n = 1; n < LOOKS_MISSED; n++) await takeOutTheGone();
    for (let n = 1; n < LOOKS_MISSED; n++) await fresh.takeOutTheGone();
    expect(listed()).toEqual(["alice", "bob"]);
  });

  it("is started with the app, once", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/instrumentation.ts", "utf8")).toContain("startVoiceWatch();");
    const first = globalState.thecordVoiceWatch;
    startVoiceWatch();
    expect(globalState.thecordVoiceWatch).toBe(first);
  });
});
