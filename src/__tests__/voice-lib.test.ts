// @vitest-environment node
// The parts of voice that need no database: the settings, the tokens and the signature of the media server's calls, the
// calls the app makes to the media server, and the client's picture of who is in which room.
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readVoiceConfig, voiceAvailable, VOICE_ENV, type VoiceConfig } from "@/lib/voice/config";
import {
  connectionOf,
  connectionsIn,
  deleteRoom,
  JOIN_TOKEN_TTL_SECONDS,
  mintJoinToken,
  openRooms,
  readWebhook,
  removeParticipant,
  setCanPublish,
  signJwt,
  verifyJwt,
} from "@/lib/voice/livekit";
import { applyVoiceEvent, emptyVoice, micOpen, participantsIn, voiceFromList } from "@/lib/voice/state";
import { canSpeakInCall } from "@/lib/rbac";
import type { RealtimeVoiceParticipant, WireEvent } from "@/lib/realtime/bus";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const env = { LIVEKIT_URL: "wss://voice.example.test", LIVEKIT_API_KEY: "key", LIVEKIT_API_SECRET: "secret-secret-secret-secret" };
const config: VoiceConfig = { url: "wss://voice.example.test", apiUrl: "https://voice.example.test", apiKey: "key", apiSecret: env.LIVEKIT_API_SECRET };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readVoiceConfig", () => {
  it("reads the address, the key and the secret", () => {
    expect(readVoiceConfig(env)).toEqual(config);
  });

  it("names its settings in one place", () => {
    expect(VOICE_ENV).toEqual({ url: "LIVEKIT_URL", apiUrl: "LIVEKIT_API_URL", apiKey: "LIVEKIT_API_KEY", apiSecret: "LIVEKIT_API_SECRET" });
  });

  it("is null, so voice is off, when any of the three is missing or empty", () => {
    for (const name of ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]) {
      expect(readVoiceConfig({ ...env, [name]: undefined })).toBeNull();
      expect(readVoiceConfig({ ...env, [name]: "  " })).toBeNull();
    }
    expect(readVoiceConfig({})).toBeNull();
  });

  it("has calls only where the encryption is on as well: they take their keys from the encrypted group", () => {
    expect(voiceAvailable({ ...env, E2EE_ENABLED: "true" })).toBe(true);
    expect(voiceAvailable(env)).toBe(false);
    expect(voiceAvailable({ E2EE_ENABLED: "true" })).toBe(false);
  });

  it("is null for an address that is not a web address", () => {
    expect(readVoiceConfig({ ...env, LIVEKIT_URL: "voice.example.test" })).toBeNull();
    expect(readVoiceConfig({ ...env, LIVEKIT_URL: "ftp://voice.example.test" })).toBeNull();
  });

  it("calls the server API over http(s) at the address a browser uses, unless told another", () => {
    expect(readVoiceConfig({ ...env, LIVEKIT_URL: "ws://localhost:7880/" })).toMatchObject({ url: "ws://localhost:7880", apiUrl: "http://localhost:7880" });
    expect(readVoiceConfig({ ...env, LIVEKIT_API_URL: "http://livekit:7880/" })).toMatchObject({ url: "wss://voice.example.test", apiUrl: "http://livekit:7880" });
  });

  it("gives a browser a ws or wss address even when an http one was set", () => {
    expect(readVoiceConfig({ ...env, LIVEKIT_URL: "https://voice.example.test" })).toMatchObject({ url: "wss://voice.example.test", apiUrl: "https://voice.example.test" });
  });
});

describe("tokens", () => {
  const now = 1_800_000_000;

  it("signs and verifies with HS256 and nothing else", () => {
    const token = signJwt("s3cret-s3cret-s3cret", { a: 1, exp: now + 60 });
    expect(JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" });
    expect(verifyJwt("s3cret-s3cret-s3cret", token, now)).toEqual({ a: 1, exp: now + 60 });
    expect(verifyJwt("other", token, now)).toBeNull();
  });

  it("refuses a token that has run out, one that is not yet valid, one with another algorithm and one that is cut", () => {
    expect(verifyJwt("k", signJwt("k", { exp: now - 1 }), now)).toBeNull();
    expect(verifyJwt("k", signJwt("k", { nbf: now + 3600 }), now)).toBeNull();
    const none = ["eyJhbGciOiJub25lIn0", Buffer.from("{}").toString("base64url"), ""].join(".");
    expect(verifyJwt("k", none, now)).toBeNull();
    const [head, body] = signJwt("k", {}).split(".");
    expect(verifyJwt("k", `${head}.${body}`, now)).toBeNull();
    expect(verifyJwt("k", "x.y.z", now)).toBeNull();
  });

  it("refuses a token whose body was changed after it was signed", () => {
    const [head, , signature] = signJwt("k", { sub: "bob", exp: now + 60 }).split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "alice", exp: now + 60 })).toString("base64url");
    expect(verifyJwt("k", `${head}.${forged}.${signature}`, now)).toBeNull();
  });

  it("makes a join token for one room, one person, their device and the microphone, good for a minute", () => {
    const token = mintJoinToken(config, { room: "room-1", identity: "user-1", name: "Bob", canPublish: true, deviceId: "device-1" }, now);
    expect(verifyJwt(config.apiSecret, token, now)).toEqual({
      iss: "key",
      sub: "user-1",
      name: "Bob",
      metadata: "device-1",
      exp: now + JOIN_TOKEN_TTL_SECONDS,
      nbf: now,
      video: { room: "room-1", roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false, canPublishSources: ["microphone"] },
    });
    expect(JOIN_TOKEN_TTL_SECONDS).toBe(60);
    expect(verifyJwt(config.apiSecret, token, now + JOIN_TOKEN_TTL_SECONDS)).toBeNull();
  });

  it("makes a listener's token with no right to publish any source", () => {
    const token = mintJoinToken(config, { room: "r", identity: "u", name: "Bob", canPublish: false, deviceId: "d" }, now);
    expect(verifyJwt(config.apiSecret, token, now)!.video).toMatchObject({ canPublish: false, canSubscribe: true, canPublishSources: [] });
  });
});

describe("readWebhook", () => {
  const body = JSON.stringify({ event: "participant_left", room: { name: "r1" }, participant: { identity: "u1", joinedAt: "1800000000" } });
  const header = (over: Record<string, unknown> = {}, text = body) =>
    signJwt(config.apiSecret, { iss: "key", exp: Math.floor(Date.now() / 1000) + 60, sha256: createHash("sha256").update(text).digest("base64"), ...over });

  it("reads a call signed for this exact body", () => {
    expect(readWebhook(config, header(), body)).toEqual({ event: "participant_left", room: "r1", identity: "u1", connection: null, deviceId: null, replaced: false, joinedAtMs: 1_800_000_000_000 });
  });

  it("tells one connection of a person from the next, the device it is of, and whether the next took its place", () => {
    const participant = { sid: "PA_1", identity: "u1", metadata: "device-1", disconnectReason: "DUPLICATE_IDENTITY" };
    const text = JSON.stringify({ event: "participant_left", room: { name: "r1" }, participant });
    expect(readWebhook(config, header({}, text), text)).toMatchObject({ connection: "PA_1", deviceId: "device-1", replaced: true });
    const other = JSON.stringify({ event: "participant_left", room: { name: "r1" }, participant: { ...participant, metadata: "", disconnectReason: "CLIENT_INITIATED" } });
    expect(readWebhook(config, header({}, other), other)).toMatchObject({ connection: "PA_1", deviceId: null, replaced: false });
  });

  it("takes the start of the connection in milliseconds when the server gives it", () => {
    const text = JSON.stringify({ event: "participant_left", room: { name: "r1" }, participant: { identity: "u1", joinedAt: "1800000000", joinedAtMs: "1800000000123" } });
    expect(readWebhook(config, header({}, text), text)!.joinedAtMs).toBe(1_800_000_000_123);
  });

  it("says how a published track is encrypted, NONE when the server leaves the field out", () => {
    for (const [track, expected] of [[{ encryption: "GCM" }, "GCM"], [{ sid: "TR_1" }, "NONE"]] as const) {
      const text = JSON.stringify({ event: "track_published", room: { name: "r1" }, participant: { identity: "u1" }, track });
      expect(readWebhook(config, header({}, text), text)!.trackEncryption).toBe(expected);
    }
  });

  it("accepts the Bearer form of the header", () => {
    expect(readWebhook(config, `Bearer ${header()}`, body)).not.toBeNull();
  });

  it("refuses no header, a header that is not a token, another key, another secret, another body and a body that is not JSON", () => {
    expect(readWebhook(config, null, body)).toBeNull();
    expect(readWebhook(config, "nope", body)).toBeNull();
    expect(readWebhook(config, header({ iss: "other" }), body)).toBeNull();
    expect(readWebhook({ ...config, apiSecret: "another-secret-another-secret" }, header(), body)).toBeNull();
    expect(readWebhook(config, header(), body + " ")).toBeNull();
    expect(readWebhook(config, header({}, "nope"), "nope")).toBeNull();
    expect(readWebhook(config, header({ sha256: undefined }), body)).toBeNull();
  });
});

describe("the calls to the media server", () => {
  const stub = (status = 200) => {
    const fetchMock = vi.fn(async () => new Response("{}", { status }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("removes a participant with an admin token for that room", async () => {
    const fetchMock = stub();
    await expect(removeParticipant(config, "r1", "u1")).resolves.toBe(true);
    const [address, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; body: string; headers: Record<string, string> }];
    expect(address).toBe("https://voice.example.test/twirp/livekit.RoomService/RemoveParticipant");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ room: "r1", identity: "u1", revoke_token_ts: expect.any(Number) });
    expect(verifyJwt(config.apiSecret, init.headers.Authorization.replace("Bearer ", ""))).toMatchObject({ iss: "key", video: { roomAdmin: true, room: "r1" } });
  });

  it("sets whether a participant may publish, the microphone only", async () => {
    const fetchMock = stub();
    await setCanPublish(config, "r1", "u1", true);
    await setCanPublish(config, "r1", "u1", false);
    const bodies = fetchMock.mock.calls.map((call) => JSON.parse((call as unknown as [string, { body: string }])[1].body));
    expect(bodies[0].permission).toEqual({ can_subscribe: true, can_publish: true, can_publish_data: false, can_publish_sources: ["MICROPHONE"] });
    expect(bodies[1].permission).toEqual({ can_subscribe: true, can_publish: false, can_publish_data: false, can_publish_sources: [] });
  });

  it("closes a room", async () => {
    const fetchMock = stub();
    await deleteRoom(config, "r1");
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/RoomService\/DeleteRoom$/);
  });

  it("reads who is connected, to a room and by which device, and nobody from a room that is not open", async () => {
    const answers = (body: unknown, status = 200) => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };
    answers({ sid: "PA_1", identity: "u1", metadata: "device-1" });
    expect(await connectionOf(config, "r1", "u1")).toEqual({ identity: "u1", connection: "PA_1", deviceId: "device-1" });
    answers({ participants: [{ sid: "PA_1", identity: "u1", metadata: "device-1" }, { sid: "PA_2", identity: "u2" }] });
    expect(await connectionsIn(config, "r1")).toEqual([
      { identity: "u1", connection: "PA_1", deviceId: "device-1" },
      { identity: "u2", connection: "PA_2", deviceId: null },
    ]);
    answers({}, 404);
    expect(await connectionOf(config, "r1", "u1")).toBeNull();
    expect(await connectionsIn(config, "r1")).toEqual([]);
  });

  it("asks which of its own rooms are open with a right to list and no more, and takes no other room for its own", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ rooms: [{ name: "r1" }, { name: "somebody-elses" }] })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await openRooms(config, ["r1", "r2"])).toEqual(["r1"]);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string; headers: Record<string, string> }];
    expect(JSON.parse(init.body)).toEqual({ names: ["r1", "r2"] });
    expect(verifyJwt(config.apiSecret, init.headers.Authorization.replace("Bearer ", ""))!.video).toEqual({ roomList: true });
  });

  it("counts 404 as nobody there (false) and anything else that fails as an error", async () => {
    stub(404);
    await expect(removeParticipant(config, "r1", "u1")).resolves.toBe(false);
    stub(500);
    await expect(removeParticipant(config, "r1", "u1")).rejects.toMatchObject({ name: "Error", status: 500, action: "RemoveParticipant" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    await expect(removeParticipant(config, "r1", "u1")).rejects.toMatchObject({ status: null });
  });
});

describe("canSpeakInCall", () => {
  it.each([
    ["OWNER", false, false, true],
    ["MODERATOR", false, false, true],
    ["GUEST", false, false, true],
    ["OWNER", true, false, true],
    ["MODERATOR", true, false, true],
    ["GUEST", true, false, false],
    ["GUEST", false, true, false],
    ["MODERATOR", false, true, false],
  ] as const)("%s, restricted %s, muted by a moderator %s: speaks %s", (role, restricted, muted, speaks) => {
    expect(canSpeakInCall(role, restricted, muted)).toBe(speaks);
  });
});

describe("the client's picture of voice", () => {
  const person = (userId: string, channelId: string, extra: Partial<RealtimeVoiceParticipant> = {}): RealtimeVoiceParticipant => ({
    userId,
    channelId,
    memberId: `member-${userId}`,
    role: "GUEST",
    muted: false,
    deafened: false,
    serverMuted: false,
    joinedAt: "2026-12-15T09:00:00.000Z",
    ...extra,
  });
  const joined = (p: RealtimeVoiceParticipant): WireEvent => ({ type: "voice.joined", participant: p });
  const channel = (id: string) => ({ id, name: id, position: 0, topic: null, kind: "VOICE" as const, serverId: "s", createdAt: "2026-12-15T09:00:00.000Z" });

  it("knows a microphone is open only when nothing has closed it", () => {
    expect(micOpen(person("a", "c"))).toBe(true);
    expect(micOpen(person("a", "c", { muted: true }))).toBe(false);
    expect(micOpen(person("a", "c", { deafened: true }))).toBe(false);
    expect(micOpen(person("a", "c", { serverMuted: true }))).toBe(false);
  });

  it("starts from a fetched list, in whichever order it and the events arrive", () => {
    const list = [person("a", "c1"), person("b", "c1")];
    const fromList = voiceFromList(list);
    const viaEvents = applyVoiceEvent(applyVoiceEvent(emptyVoice, joined(list[0])), joined(list[1]));
    expect(fromList).toEqual(viaEvents);
    // The same event twice changes nothing: the very same object comes back
    expect(applyVoiceEvent(fromList, joined(list[0]))).toBe(fromList);
  });

  it("moves a person to the channel they joined and keeps them in one only", () => {
    let state = applyVoiceEvent(emptyVoice, joined(person("a", "c1")));
    state = applyVoiceEvent(state, joined(person("a", "c2")));
    expect(participantsIn(state, "c1")).toEqual([]);
    expect(participantsIn(state, "c2").map((p) => p.userId)).toEqual(["a"]);
  });

  it("lists a channel in the order people came in, then by id", () => {
    const state = voiceFromList([
      person("z", "c1", { joinedAt: "2026-12-15T09:00:01.000Z" }),
      person("b", "c1", { joinedAt: "2026-12-15T09:00:00.000Z" }),
      person("a", "c1", { joinedAt: "2026-12-15T09:00:00.000Z" }),
      person("x", "c2"),
    ]);
    expect(participantsIn(state, "c1").map((p) => p.userId)).toEqual(["a", "b", "z"]);
  });

  it("removes a person who left, and ignores a late leave from a channel they have since left", () => {
    let state = applyVoiceEvent(emptyVoice, joined(person("a", "c1")));
    state = applyVoiceEvent(state, joined(person("a", "c2")));
    expect(applyVoiceEvent(state, { type: "voice.left", channelId: "c1", userId: "a" })).toBe(state);
    state = applyVoiceEvent(state, { type: "voice.left", channelId: "c2", userId: "a" });
    expect(state.participants).toEqual({});
  });

  it("marks who is speaking, never someone with a closed microphone, and clears it when they leave or mute", () => {
    let state = voiceFromList([person("a", "c1"), person("b", "c1", { muted: true })]);
    state = applyVoiceEvent(state, { type: "voice.heard", channelId: "c1", userId: "a", speaking: true });
    state = applyVoiceEvent(state, { type: "voice.heard", channelId: "c1", userId: "b", speaking: true });
    expect(state.speaking).toEqual({ a: true });

    expect(applyVoiceEvent(state, { type: "voice.heard", channelId: "c1", userId: "a", speaking: true })).toBe(state);
    expect(applyVoiceEvent(state, { type: "voice.heard", channelId: "other", userId: "a", speaking: true })).toBe(state);

    const muted = applyVoiceEvent(state, { type: "voice.updated", participant: person("a", "c1", { muted: true }) });
    expect(muted.speaking).toEqual({});
    const gone = applyVoiceEvent(state, { type: "voice.left", channelId: "c1", userId: "a" });
    expect(gone.speaking).toEqual({});
    const stopped = applyVoiceEvent(state, { type: "voice.heard", channelId: "c1", userId: "a", speaking: false });
    expect(stopped.speaking).toEqual({});
  });

  it("keeps the speaking mark through a change that leaves the microphone open", () => {
    let state = voiceFromList([person("a", "c1")]);
    state = applyVoiceEvent(state, { type: "voice.heard", channelId: "c1", userId: "a", speaking: true });
    state = applyVoiceEvent(state, { type: "voice.updated", participant: person("a", "c1", { role: "MODERATOR" }) });
    expect(state.speaking).toEqual({ a: true });
  });

  it("drops the speaking mark of whoever a fetched list no longer has, and of whoever it shows muted", () => {
    let state = voiceFromList([person("a", "c1"), person("b", "c1")]);
    state = applyVoiceEvent(state, { type: "voice.heard", channelId: "c1", userId: "a", speaking: true });
    state = applyVoiceEvent(state, { type: "voice.heard", channelId: "c1", userId: "b", speaking: true });
    const next = voiceFromList([person("a", "c1"), person("b", "c1", { muted: true })], state);
    expect(next.speaking).toEqual({ a: true });
    expect(voiceFromList([], state)).toEqual(emptyVoice);
  });

  it("empties a channel that is deleted and a member who is removed", () => {
    let state = voiceFromList([person("a", "c1"), person("b", "c2")]);
    state = applyVoiceEvent(state, { type: "voice.heard", channelId: "c1", userId: "a", speaking: true });
    const withoutChannel = applyVoiceEvent(state, { type: "channel.deleted", channel: channel("c1") });
    expect(Object.keys(withoutChannel.participants)).toEqual(["b"]);
    expect(withoutChannel.speaking).toEqual({});
    expect(applyVoiceEvent(state, { type: "channel.deleted", channel: channel("elsewhere") })).toBe(state);
    expect(Object.keys(applyVoiceEvent(state, { type: "member.removed", userId: "b", memberId: "m" }).participants)).toEqual(["a"]);
    expect(applyVoiceEvent(state, { type: "member.removed", userId: "nobody", memberId: "m" })).toBe(state);
  });

  it("leaves an event that is not about voice alone", () => {
    const state = voiceFromList([person("a", "c1")]);
    expect(applyVoiceEvent(state, { type: "typing", channelId: "c1", userId: "a" })).toBe(state);
  });
});
