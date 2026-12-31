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
  /** How often a sender was given a microphone that already sounds. */
  handedOverOpen: 0,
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
import { DEFAULT_CAPTURE, type CaptureChoice } from "@/lib/voice/capture";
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
  constructor(public constraints: MediaTrackConstraints = {}) {
    super();
  }
  stop() {
    this.readyState = "ended";
  }
  getSettings = () => {
    return { deviceId: (this.constraints.deviceId as { exact?: string } | undefined)?.exact ?? "d1", channelCount: 1 };
  };
  getConstraints = () => ({ ...this.constraints });
  applyConstraints = async () => {};
  clone = () => new FakeTrack();
}

/** The microphones the browser has handed out, and what it waits for before it does (a permission prompt). */
let microphones: FakeTrack[] = [];
let prompt: Promise<void> | null = null;
/** The microphones that are plugged in, and whether the browser refuses to give one. */
let plugged = ["d1"];
let refusing = false;

/** A browser that encrypts by script transform (Firefox, Safari), unless `transform` makes that fail. */
function browser(userAgent: string, transform: unknown = class { constructor(public worker: unknown, public options: unknown) {} }) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  class Sender {
    transform: unknown = null;
    constructor(public track: FakeTrack | null) {
      S.senders.push(this);
    }
    async replaceTrack(track: FakeTrack | null) {
      if (track?.enabled) S.handedOverOpen += 1;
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
      removeTrack = (track: FakeTrack) => void (this.tracks = this.tracks.filter((one) => one !== track));
    },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      getUserMedia: async ({ audio }: { audio: MediaTrackConstraints }) => {
        await prompt;
        const { exact } = (audio.deviceId ?? {}) as { exact?: string };
        if (exact && !plugged.includes(exact)) throw Object.assign(new Error("not there"), { name: "OverconstrainedError" });
        if (refusing) throw new DOMException("busy", "NotReadableError");
        const track = new FakeTrack(audio);
        microphones.push(track);
        return new (globalThis as any).MediaStream([track]);
      },
      enumerateDevices: async () => plugged.map((deviceId) => ({ kind: "audioinput", deviceId, label: deviceId, groupId: deviceId })),
    }),
  });
}

type Transport = ReturnType<typeof createLiveKitTransport>;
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
  plugged = ["d1"];
  refusing = false;
  S.handedOverOpen = 0;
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

describe("the microphone the person chose", () => {
  const studio: CaptureChoice = { ...DEFAULT_CAPTURE, microphone: { id: "studio", label: "Studio" }, noiseSuppression: false };
  const asStudio = { deviceId: { exact: "studio" }, channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: false, voiceIsolation: false, autoGainControl: true };
  const last = () => microphones[microphones.length - 1];

  beforeEach(() => {
    plugged = ["d1", "studio"];
  });

  it("is what the call opens with, chosen before the connection or in it", async () => {
    browser(FIREFOX);
    const early = createLiveKitTransport({ onHeard: vi.fn(), onPresent: vi.fn(), onKeyNeeded: vi.fn(), onDisconnected: vi.fn() });
    await early.setCapture(studio);
    await early.connect("wss://x.test", token({ sub: "alice" }), { self: alice, key: await epochKey(1) });
    await early.setMicrophone(true);
    expect(last().constraints).toEqual(asStudio);
    await early.disconnect();

    const { transport } = await connected();
    await transport.setCapture(studio);
    expect(microphones).toHaveLength(1);
    await transport.setMicrophone(true);
    expect(last().constraints).toEqual(asStudio);
    await transport.disconnect();
  });

  it("takes the place of an open one at once, on the sender whose frames are encrypted, and handed over silent", async () => {
    browser(FIREFOX);
    const { transport, handlers } = await connected();
    await transport.setMicrophone(true);
    const negotiated = S.negotiated.length;
    const senders = [...S.senders];
    await transport.setCapture(studio);
    expect(microphones).toHaveLength(2);
    expect(last().constraints).toEqual(asStudio);
    expect(live()).toBe(1);
    const sending = S.senders.filter((sender) => sender.track?.readyState === "live");
    expect(sending).toHaveLength(1);
    expect(sending[0].track).toBe(last());
    expect(sending[0].transform).toBeTruthy();
    expect(S.senders).toEqual(senders);
    expect(S.negotiated).toHaveLength(negotiated);
    expect(S.handedOverOpen).toBe(0);
    expect(handlers.onDisconnected).not.toHaveBeenCalled();
    await transport.disconnect();
    expect(live()).toBe(0);
  });

  it.each([
    ["muted", (transport: Transport) => transport.setMicrophone(false)],
    ["held for a key", (transport: Transport) => transport.suspend()],
  ])("does not open the microphone of somebody who is %s, and is what it opens with after", async (_name, close) => {
    browser(FIREFOX);
    const { transport } = await connected();
    await transport.setMicrophone(true);
    await close(transport);
    await transport.setCapture(studio);
    expect(microphones).toHaveLength(1);
    expect(live()).toBe(0);
    await transport.rekey(await epochKey(2));
    await transport.setMicrophone(true);
    expect(last().constraints).toEqual(asStudio);
    expect(live()).toBe(1);
    await transport.disconnect();
  });

  it("stays silent and is let go of when the person mutes while the browser is opening it", async () => {
    browser(FIREFOX);
    const { transport } = await connected();
    await transport.setMicrophone(true);
    let allow = () => {};
    prompt = new Promise<void>((resolve) => (allow = resolve));
    const changing = transport.setCapture(studio);
    await turn();
    await transport.setMicrophone(false);
    allow();
    await changing;
    expect(microphones).toHaveLength(2);
    expect(microphones.every((microphone) => microphone.readyState === "ended")).toBe(true);
    expect(S.handedOverOpen).toBe(0);
    await transport.disconnect();
  });

  it("is the last of two quick choices, with nothing of the first left open", async () => {
    browser(FIREFOX);
    const { transport } = await connected();
    await transport.setMicrophone(true);
    await Promise.all([transport.setCapture(studio), transport.setCapture(DEFAULT_CAPTURE)]);
    expect(live()).toBe(1);
    expect(last().constraints).toMatchObject({ deviceId: { ideal: "default" }, noiseSuppression: true });
    await transport.disconnect();
  });

  it("says when the browser does not give it, and the next choice opens one that it gives", async () => {
    browser(FIREFOX);
    const { transport } = await connected();
    refusing = true;
    await expect(transport.setMicrophone(true)).rejects.toThrow("busy");
    refusing = false;
    await transport.setCapture(studio);
    expect(live()).toBe(1);

    refusing = true;
    await expect(transport.setCapture(DEFAULT_CAPTURE)).rejects.toThrow("busy");
    expect(live()).toBe(0);
    refusing = false;
    await transport.setCapture(studio);
    expect(live()).toBe(1);
    await transport.disconnect();
  });

  it("gives way to the browser's default while it is unplugged, and is taken again when it is back", async () => {
    browser(FIREFOX);
    plugged = ["d1"];
    const { transport } = await connected();
    await transport.setCapture(studio);
    await transport.setMicrophone(true);
    expect(last().getSettings().deviceId).toBe("d1");
    expect(live()).toBe(1);
    // The same for a change in the call, and after a mute
    await transport.setCapture({ ...studio, echoCancellation: false });
    expect(last().constraints).toMatchObject({ deviceId: { ideal: "default" }, echoCancellation: false });
    await transport.setMicrophone(false);
    await transport.setMicrophone(true);
    expect(last().getSettings().deviceId).toBe("d1");
    expect(live()).toBe(1);
    plugged = ["d1", "studio"];
    navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
    await vi.waitFor(() => expect(last().getSettings().deviceId).toBe("studio"));
    await turn();
    expect(live()).toBe(1);
    await transport.disconnect();
  });
});

describe("the sound of one person", () => {
  it("plays through one element, also when the connection hands the same sound over again and after a rejoin", async () => {
    browser(FIREFOX);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue();
    const sources = new WeakMap<object, unknown>();
    Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
      configurable: true,
      get() {
        return sources.get(this) ?? null;
      },
      set(value) {
        sources.set(this, value);
      },
    });
    const elements = () => [...document.querySelectorAll<HTMLMediaElement>("[data-voice-sound] audio")];
    const bob = (sid: string) => ({ sid, identity: "bob", state: 2, name: "", metadata: "phone", attributes: {}, dataTracks: [], permission: { canPublish: true, canPublishSources: [] }, tracks: [{ sid: `TR_${sid}`, type: 0, source: 2, encryption: 1, muted: false, name: "", codecs: [], layers: [], audioFeatures: [] }] });
    const arrives = (sid: string, track: FakeTrack) =>
      S.room.onTrackAdded(track, Object.assign(new (globalThis as any).MediaStream([track]), { id: `${sid}|TR_${sid}`, addEventListener() {}, removeEventListener() {} }), { getStats: async () => new Map() });

    for (const call of ["first", "rejoined"]) {
      const { transport } = await connected();
      S.room.handleParticipantUpdates([bob("PA_1")]);
      const voice = new FakeTrack();
      arrives("PA_1", voice);
      expect(elements(), call).toHaveLength(1);
      arrives("PA_1", voice);
      arrives("PA_1", new FakeTrack());
      expect(elements(), call).toHaveLength(1);
      expect((elements()[0].srcObject as any).getAudioTracks(), call).toHaveLength(1);
      await transport.disconnect();
      expect(elements(), call).toHaveLength(0);
    }
    delete (HTMLMediaElement.prototype as any).srcObject;
  });
});
