// An encrypted microphone on its way to the media server, through the real binding and the installed (patched) library: its room,
// its participant and its encryption manager. Stand-ins are the server's answers, the peer connection, the worker and the
// microphone. What matters is what a sender looks like at the moment it is negotiated, because sound may leave from then on: in
// Firefox and Safari a sender with no transform sends it as it is.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceDevice, VoiceEpochKey } from "@/lib/voice/types";

/* eslint-disable @typescript-eslint/no-explicit-any -- what these stand-ins reach into is private to the library */

const S = vi.hoisted(() => ({
  room: null as any,
  identity: "alice",
  senders: [] as any[],
  negotiated: [] as { live: boolean; protected: boolean }[],
  /** The server's word that it has taken a track in; a test may hold it back. */
  published: null as null | (() => Promise<void>),
}));

vi.mock("livekit-client", async (original) => {
  const real = await original<any>();
  class Room extends real.Room {
    constructor(options: any) {
      super(options);
      S.room = this;
      // The server's JOIN. Everything after it is the library's own code
      (this as any).connectSignal = async (_url: string, _token: string, engine: any, options: any) => {
        engine._isNewlyCreated = false;
        engine._isClosed = false;
        engine.canReserve = false;
        (this as any).registerConnectionReconcile = () => {};
        engine.signalOpts = { e2eeEnabled: true, ...options };
        engine.setupSignalClientCallbacks();
        await engine.configure();
        engine.waitForPCInitialConnection = async () => {};
        for (const call of ["sendMuteTrack", "sendUpdateLocalAudioTrack", "sendUpdateSubscriptionPermissions"]) engine.client[call] = vi.fn();
        engine.addTrack = async () => {
          await S.published?.();
          return { sid: "TR1", type: 0, source: 2, encryption: 1, mimeType: "audio/opus", audioFeatures: [], codecs: [], layers: [], simulcast: false, muted: false, name: "" };
        };
        engine.negotiate = async () => {
          for (const sender of S.senders) S.negotiated.push({ live: sender.track?.readyState === "live", protected: !!sender.transform });
        };
        const join = {
          serverVersion: "1.14.0",
          serverInfo: { version: "1.14.0", protocol: 16 },
          room: { name: "r", sid: "RM", metadata: "", numParticipants: 1 },
          participant: { sid: "PA", identity: S.identity, state: 2, name: "", metadata: "", attributes: {}, tracks: [], dataTracks: [], permission: { canPublish: true, canSubscribe: true, canPublishSources: [] } },
          otherParticipants: [],
          enabledPublishCodecs: [{ mime: "audio/opus" }, { mime: "video/VP8" }],
        };
        engine.emit("signalConnected", join);
        return join;
      };
    }
  }
  return { ...real, Room };
});

import { setLogLevel } from "livekit-client";
import { createLiveKitTransport } from "@/lib/voice/livekit-transport";

const token = (claims: object) => ["{}", JSON.stringify(claims), "x"].map((part) => Buffer.from(part).toString("base64url")).join(".");
const alice: VoiceDevice = { userId: "alice", deviceId: "phone" };
const devices = [alice, { userId: "bob", deviceId: "phone" }];
async function epochKey(epoch: number, over: Partial<VoiceEpochKey> = {}): Promise<VoiceEpochKey> {
  return { groupId: "g1", epoch, key: await crypto.subtle.importKey("raw", new Uint8Array(32).fill(epoch), "HKDF", false, ["deriveBits"]), devices, ...over };
}

const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

class FakeTrack extends EventTarget {
  kind = "audio";
  id = `mic-${Math.random()}`;
  enabled = true;
  muted = false;
  readyState = "live";
  label = "mic";
  stop() {
    this.readyState = "ended";
  }
  getSettings = () => ({ deviceId: "d1", channelCount: 1 });
  getConstraints = () => ({});
  applyConstraints = async () => {};
  clone = () => new FakeTrack();
}

/** The microphones the browser has handed out, and what it waits for before it does (a permission prompt). */
let microphones: FakeTrack[] = [];
let prompt: Promise<void> | null = null;

/** A browser that encrypts by script transform (Firefox, Safari), unless `transform` makes that fail. */
function browser(userAgent: string, transform: unknown = class { constructor(public worker: unknown, public options: unknown) {} }) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  class Sender {
    transform: unknown = null;
    constructor(public track: FakeTrack | null) {
      S.senders.push(this);
    }
    async replaceTrack(track: FakeTrack | null) {
      this.track = track;
    }
    getParameters = () => ({ encodings: [{}] });
    setParameters = async () => {};
    getStats = async () => new Map();
  }
  vi.stubGlobal("MediaStreamTrack", FakeTrack);
  vi.stubGlobal("RTCRtpSender", Sender);
  vi.stubGlobal("RTCRtpReceiver", class {});
  vi.stubGlobal("RTCRtpTransceiver", class {});
  vi.stubGlobal("RTCRtpScriptTransform", transform);
  vi.stubGlobal(
    "RTCPeerConnection",
    class extends EventTarget {
      transceivers: any[] = [];
      signalingState = "stable";
      connectionState = "connected";
      iceConnectionState = "connected";
      addTransceiver(track: FakeTrack | string) {
        const made = { sender: new Sender(typeof track === "string" ? null : track), receiver: { track: { kind: "audio" } }, direction: "sendonly", mid: "0", stop() {}, setCodecPreferences() {} };
        this.transceivers.push(made);
        return made;
      }
      addTrack = (track: FakeTrack) => this.addTransceiver(track).sender;
      removeTrack = (sender: Sender) => void (sender.track = null);
      getTransceivers = () => this.transceivers;
      getSenders = () => this.transceivers.map((t) => t.sender);
      getReceivers = () => [];
      createDataChannel = () => new EventTarget();
      close() {}
      setConfiguration() {}
      getConfiguration = () => ({});
      getStats = async () => new Map();
    },
  );
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      postMessage(message: { kind: string }) {
        if (message.kind === "enable") queueMicrotask(() => this.onmessage?.({ data: message }));
      }
      terminate() {}
    },
  );
  vi.stubGlobal(
    "MediaStream",
    class {
      constructor(public tracks: FakeTrack[] = []) {}
      getTracks = () => this.tracks;
      getAudioTracks = () => this.tracks;
      getVideoTracks = () => [];
      addTrack = (track: FakeTrack) => void this.tracks.push(track);
      removeTrack() {}
    },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      getUserMedia: async () => {
        await prompt;
        const track = new FakeTrack();
        microphones.push(track);
        return new (globalThis as any).MediaStream([track]);
      },
      enumerateDevices: async () => [],
    }),
  });
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 30));
const live = () => microphones.filter((m) => m.readyState === "live" && m.enabled).length;
const plain = () => S.negotiated.filter((sender) => sender.live && !sender.protected);

async function connected(claims: object = { sub: "alice" }) {
  const handlers = { onHeard: vi.fn(), onPresent: vi.fn(), onKeyNeeded: vi.fn(), onDisconnected: vi.fn() };
  const transport = createLiveKitTransport(handlers);
  await transport.connect("wss://x.test", token(claims), { self: alice, key: await epochKey(1) });
  return { transport, handlers };
}

setLogLevel("silent");

beforeEach(() => {
  S.senders = [];
  S.negotiated = [];
  S.identity = "alice";
  S.published = null;
  microphones = [];
  prompt = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a microphone that is published", () => {
  it.each([["Firefox", FIREFOX], ["Safari", SAFARI]])("has its frames encrypted before anything is negotiated, in %s", async (_name, userAgent) => {
    browser(userAgent);
    const { transport, handlers } = await connected();
    await transport.setMicrophone(true);
    expect(S.negotiated).toContainEqual({ live: true, protected: true });
    expect(plain()).toEqual([]);
    expect(live()).toBe(1);
    expect(handlers.onDisconnected).not.toHaveBeenCalled();
    await transport.disconnect();
  });

  it.each([
    ["Firefox, whose transform cannot be made", FIREFOX, class { constructor() { throw new Error("no transform"); } }],
    ["Safari, whose transform cannot be made", SAFARI, class { constructor() { throw new Error("no transform"); } }],
    // The library then takes Chromium's way, which this browser does not have
    ["a Firefox that calls itself Chrome", CHROME, undefined],
  ])("ends the call in %s, and nothing of it is negotiated", async (_name, userAgent, transform) => {
    browser(userAgent, transform);
    const { transport, handlers } = await connected();
    await expect(transport.setMicrophone(true)).rejects.toMatchObject({ name: "UnprotectedCallError" });
    await turn();
    expect(S.negotiated.filter((sender) => sender.live)).toEqual([]);
    expect(live()).toBe(0);
    expect(handlers.onDisconnected).toHaveBeenCalledExactlyOnceWith("unprotected");
    // The sender is out of the connection, so a later negotiation has nothing to send either
    expect(S.senders.every((sender) => sender.track === null || sender.track.readyState === "ended")).toBe(true);
  });

  it.each([
    ["none", "", {}],
    ["another person's", "bob", { sub: "bob" }],
  ])("is never asked for when the server gives this connection %s name", async (_name, identity, claims) => {
    browser(FIREFOX);
    S.identity = identity;
    const handlers = { onHeard: vi.fn(), onPresent: vi.fn(), onKeyNeeded: vi.fn(), onDisconnected: vi.fn() };
    const transport = createLiveKitTransport(handlers);
    await expect(transport.connect("wss://x.test", token(claims), { self: alice, key: await epochKey(1) })).rejects.toMatchObject({ name: "UnprotectedCallError" });
    await transport.disconnect();
    expect(microphones).toHaveLength(0);
    expect(S.negotiated.filter((sender) => sender.live)).toEqual([]);
    expect(handlers.onDisconnected).not.toHaveBeenCalled();
  });
});

describe("a microphone that was closed", () => {
  it("is not opened by the media server, blocked or not", async () => {
    browser(FIREFOX);
    const { transport } = await connected();
    await transport.setMicrophone(true);
    for (const shut of [() => transport.setMicrophone(false), async () => transport.rekey(await epochKey(2, { blocked: "uncertified_device" }))]) {
      await shut();
      expect(live()).toBe(0);
      const asked = microphones.length;
      S.room.engine.client.emit("remoteMuteChanged", "TR1", false);
      await turn();
      expect(live()).toBe(0);
      expect(microphones).toHaveLength(asked);
    }
    // The server may still close one, and the person opens it
    await transport.rekey(await epochKey(3));
    await transport.setMicrophone(true);
    expect(live()).toBe(1);
    S.room.engine.client.emit("remoteMuteChanged", "TR1", true);
    await turn();
    expect(live()).toBe(0);
    await transport.disconnect();
  });

  it("closes at once while the server holds back its word that the track is published", async () => {
    browser(FIREFOX);
    const { transport } = await connected();
    let accept = () => {};
    S.published = () => new Promise<void>((resolve) => (accept = resolve));
    const opening = transport.setMicrophone(true);
    await vi.waitFor(() => expect(S.negotiated).toContainEqual({ live: true, protected: true }));
    expect(live()).toBe(1);

    await transport.rekey(await epochKey(2, { blocked: "owed_removal" }));
    expect(live()).toBe(0);
    accept();
    await opening;
    expect(live()).toBe(0);

    // It is not stuck: a good key and the person's wish open it again
    await transport.rekey(await epochKey(3));
    await transport.setMicrophone(true);
    expect(live()).toBe(1);
    await transport.disconnect();
  });

  it("stays closed when the person muted while the browser was still asking for permission", async () => {
    browser(FIREFOX);
    const { transport } = await connected();
    let allow = () => {};
    prompt = new Promise<void>((resolve) => (allow = resolve));
    const opening = transport.setMicrophone(true);
    await turn();
    await transport.setMicrophone(false);
    allow();
    await opening;
    expect(microphones).toHaveLength(1);
    expect(live()).toBe(0);
    await transport.disconnect();
  });
});
