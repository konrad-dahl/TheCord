// The binding of the media client to the interface: what it asks the library for, how a drop is told, how the others'
// sound is played and stopped, and what it does about a browser that will not start the sound. The library is a
// stand-in that records what it is asked and lets a test make it say things; no media server and no microphone are used.
// The key provider and the worker are stand-ins too; voice-key-provider.test.ts runs the real ones.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { audioTrack, stubAudio, type FakeAudio } from "./fake-audio";
import type { VoiceTransportHandlers } from "@/lib/voice/transport";
import type { VoiceEpochKey } from "@/lib/voice/types";

const kit = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;

  class Emitter {
    listeners = new Map<string, Listener[]>();
    on(event: string, listener: Listener) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
      return this;
    }
    emit(event: string, ...args: unknown[]) {
      for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }
    removeAllListeners() {
      this.listeners.clear();
      return this;
    }
  }

  class FakeParticipant extends Emitter {
    identity = "alice";
    isMicrophoneEnabled = false;
    /** The track the microphone gives, when a test cares. */
    microphone: { mediaStreamTrack: unknown } | undefined;
    setMicrophoneEnabled = vi.fn<(open: boolean) => Promise<void>>(async (open) => void (this.isMicrophoneEnabled = open));
    getTrackPublication = () => ({ track: this.microphone });
  }

  class FakeRoom extends Emitter {
    static made: FakeRoom[] = [];
    /** What the next room made does on its connect and its startAudio, once, in place of the plain success. */
    static plan: { connect?: (room: FakeRoom) => Promise<void>; startAudio?: (room: FakeRoom) => Promise<void> } = {};
    localParticipant = new FakeParticipant();
    canPlaybackAudio = true;
    remoteParticipants = new Map<string, { identity: string; metadata?: string }>();
    setE2EEEnabled = vi.fn<(enabled: boolean) => Promise<void>>(async () => {});
    connect = vi.fn<(url: string, token: string) => Promise<void>>(async () => {});
    disconnect = vi.fn(async () => undefined);
    startAudio = vi.fn(async () => undefined);
    constructor(public options: Record<string, unknown>) {
      super();
      FakeRoom.made.push(this);
      const { connect, startAudio } = FakeRoom.plan;
      FakeRoom.plan = {};
      if (connect) this.connect.mockImplementationOnce(async () => connect(this));
      if (startAudio) this.startAudio.mockImplementationOnce(async () => startAudio(this));
    }
  }

  return {
    FakeRoom,
    supported: { value: true },
    encryptionSupported: { value: true },
    exports: {
      Room: FakeRoom,
      RoomEvent: {
        TrackSubscribed: "trackSubscribed",
        TrackUnsubscribed: "trackUnsubscribed",
        AudioPlaybackStatusChanged: "audioPlaybackChanged",
        Disconnected: "disconnected",
        ParticipantConnected: "participantConnected",
        ParticipantMetadataChanged: "participantMetadataChanged",
        ParticipantDisconnected: "participantDisconnected",
        Reconnected: "reconnected",
        EncryptionError: "encryptionError",
      },
      Track: { Kind: { Audio: "audio", Video: "video" } },
      DisconnectReason: {
        UNKNOWN_REASON: 0,
        CLIENT_INITIATED: 1,
        DUPLICATE_IDENTITY: 2,
        SERVER_SHUTDOWN: 3,
        PARTICIPANT_REMOVED: 4,
        ROOM_DELETED: 5,
        STATE_MISMATCH: 6,
        JOIN_FAILURE: 7,
        MIGRATION: 8,
        SIGNAL_CLOSE: 9,
      },
    },
  };
});

vi.mock("livekit-client", () => ({
  ...kit.exports,
  isBrowserSupported: () => kit.supported.value,
  isE2EESupported: () => kit.encryptionSupported.value,
}));

const provider = vi.hoisted(() => {
  class FakeKeyProvider {
    static made: FakeKeyProvider[] = [];
    setEpoch = vi.fn<(key: unknown, options?: { now?: boolean }) => Promise<void>>(async () => {});
    suspend = vi.fn<() => Promise<void>>(async () => {});
    setPeer = vi.fn<(userId: string, deviceId?: string) => Promise<void>>(async () => {});
    removePeer = vi.fn<(userId: string) => void>();
    dispose = vi.fn();
    constructor(public self: unknown) {
      FakeKeyProvider.made.push(this);
    }
  }
  return { FakeKeyProvider };
});

vi.mock("@/lib/voice/key-provider", () => ({ VoiceKeyProvider: provider.FakeKeyProvider }));

import { createLiveKitTransport, dropReason } from "@/lib/voice/livekit-transport";
import { createVoiceTransport } from "@/lib/voice/transport";

const { DisconnectReason } = kit.exports;

function handlersFake() {
  return {
    onDisconnected: vi.fn(),
    onAudioBlocked: vi.fn(),
    onKeyNeeded: vi.fn(),
    onHeard: vi.fn(),
    onPresent: vi.fn(),
  } satisfies VoiceTransportHandlers;
}

class FakeWorker {
  static made: FakeWorker[] = [];
  terminate = vi.fn();
  constructor(
    public url: URL,
    public options: WorkerOptions,
  ) {
    FakeWorker.made.push(this);
  }
}

const self = { userId: "alice", deviceId: "phone" };
const key = (over: Partial<VoiceEpochKey> = {}): VoiceEpochKey => ({
  groupId: "g1",
  epoch: 4,
  key: {} as CryptoKey,
  devices: [self, { userId: "bob", deviceId: "desk" }],
  ...over,
});

/** A remote track the way the library hands it over: it makes an element to play through and takes it back. */
function remoteTrack(kind: "audio" | "video" = "audio") {
  const elements: HTMLMediaElement[] = [];
  return {
    kind,
    elements,
    attach: vi.fn(() => {
      const element = document.createElement("audio");
      elements.push(element);
      return element;
    }),
    detach: vi.fn(() => elements.splice(0)),
  };
}

const room = () => kit.FakeRoom.made[kit.FakeRoom.made.length - 1];
const sink = () => document.querySelector("[data-voice-sound]");

/** Of an encrypted track, whose it is. */
const from = (identity: string) => [{ isEncrypted: true }, { identity, metadata: "desk" }];

const encryption = { self, key: key() };

describe("the media client behind the voice interface", () => {
  beforeEach(() => {
    kit.FakeRoom.made.length = 0;
    kit.FakeRoom.plan = {};
    kit.supported.value = true;
    kit.encryptionSupported.value = true;
    vi.stubGlobal("Worker", FakeWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("is what the interface connects with", () => {
    expect(createVoiceTransport).toBe(createLiveKitTransport);
  });

  describe("connecting", () => {
    it("connects to the address with the token, as a room made for sound only", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1", encryption);

      expect(kit.FakeRoom.made).toHaveLength(1);
      expect(room().connect).toHaveBeenCalledWith("wss://voice.example.test", "tok-1");
      expect(room().options).toMatchObject({
        adaptiveStream: false,
        dynacast: false,
        audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        // A muted microphone is released, so the browser's recording mark goes out
        publishDefaults: { stopMicTrackOnMute: true },
      });
    });

    it("rejects when the media server cannot be reached, and leaves nothing of the connection in the page", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      kit.FakeRoom.plan = {
        connect: async () => {
          throw new Error("could not establish pc connection");
        },
      };
      await expect(transport.connect("wss://voice.example.test", "tok-1", encryption)).rejects.toThrow("could not establish");
      await transport.disconnect();

      expect(sink()).toBeNull();
      expect(handlers.onDisconnected).not.toHaveBeenCalled();
    });

    it("tells a connect that failed once, by its rejection, and not also as a drop", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      kit.FakeRoom.plan = {
        connect: async (failing) => {
          // The library reports the end of a connect that failed on its event as well as by the promise
          failing.emit("disconnected", DisconnectReason.JOIN_FAILURE);
          throw new Error("join failed");
        },
      };
      await expect(transport.connect("wss://voice.example.test", "tok-1", encryption)).rejects.toThrow("join failed");
      expect(handlers.onDisconnected).not.toHaveBeenCalled();
    });

    it("rejects in a browser that cannot make calls, without making a room", async () => {
      kit.supported.value = false;
      const transport = createLiveKitTransport(handlersFake());
      // By the name the interface answers with "use another browser": without it the person was told to check their connection
      await expect(transport.connect("wss://voice.example.test", "tok-1", encryption)).rejects.toMatchObject({
        name: "EncryptionUnsupportedError",
        message: expect.stringContaining("cannot make calls"),
      });
      expect(kit.FakeRoom.made).toHaveLength(0);
    });

    it("does not connect when the person left while the library was loading", async () => {
      const transport = createLiveKitTransport(handlersFake());
      const pending = transport.connect("wss://voice.example.test", "tok-1", encryption);
      await transport.disconnect();
      await expect(pending).rejects.toThrow("closed before it started");
      expect(kit.FakeRoom.made).toHaveLength(0);
    });
  });

  describe("the microphone", () => {
    it("opens and closes it on the person's own track, and asks nothing before there is a room", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.setMicrophone(true);
      expect(kit.FakeRoom.made).toHaveLength(0);

      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      await transport.setMicrophone(true);
      await transport.setMicrophone(false);
      expect(room().localParticipant.setMicrophoneEnabled.mock.calls).toEqual([[true], [false]]);
    });

    it("lets the refusal of the browser reach the interface", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      room().localParticipant.setMicrophoneEnabled.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
      await expect(transport.setMicrophone(true)).rejects.toThrow("denied");
    });
  });

  describe("the others' sound", () => {
    it("plays the sound of every audio track that arrives, in the page, and takes it out when the track goes", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1", encryption);

      const bob = remoteTrack();
      room().emit("trackSubscribed", bob, ...from("bob"));
      expect(sink()!.querySelectorAll("audio")).toHaveLength(1);
      expect(sink()!.hasAttribute("hidden")).toBe(true);

      room().emit("trackUnsubscribed", bob, ...from("bob"));
      expect(bob.detach).toHaveBeenCalled();
      expect(sink()!.querySelectorAll("audio")).toHaveLength(0);
    });

    it("plays no video: nobody here is sent any", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      const picture = remoteTrack("video");
      room().emit("trackSubscribed", picture, ...from("bob"));
      expect(picture.attach).not.toHaveBeenCalled();
    });

    it("stops the sound while the person is deafened, for the tracks there are and for those that come later", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      const bob = remoteTrack();
      room().emit("trackSubscribed", bob, ...from("bob"));
      expect(bob.elements[0].muted).toBe(false);

      transport.setDeafened(true);
      expect(bob.elements[0].muted).toBe(true);

      const carla = remoteTrack();
      room().emit("trackSubscribed", carla, ...from("carla"));
      expect(carla.elements[0].muted).toBe(true);

      transport.setDeafened(false);
      expect(bob.elements[0].muted).toBe(false);
      expect(carla.elements[0].muted).toBe(false);
    });

    it("takes every element out of the page, and the room with it, when the connection ends", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      room().emit("trackSubscribed", remoteTrack(), ...from("bob"));
      await transport.disconnect();
      expect(sink()).toBeNull();
      expect(room().disconnect).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the connection ends", () => {
    it("tells a connection that was replaced by another window of the same person", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      room().emit("disconnected", DisconnectReason.DUPLICATE_IDENTITY);
      expect(handlers.onDisconnected).toHaveBeenCalledExactlyOnceWith("replaced");
    });

    it("tells a person the server removed, or whose room was closed", async () => {
      for (const reason of [DisconnectReason.PARTICIPANT_REMOVED, DisconnectReason.ROOM_DELETED]) {
        const handlers = handlersFake();
        const transport = createLiveKitTransport(handlers);
        await transport.connect("wss://voice.example.test", "tok-1", encryption);
        room().emit("disconnected", reason);
        expect(handlers.onDisconnected).toHaveBeenCalledExactlyOnceWith("removed");
      }
    });

    it("tells every other end as a drop, which the interface answers with a new try", async () => {
      for (const reason of [DisconnectReason.SERVER_SHUTDOWN, DisconnectReason.STATE_MISMATCH, DisconnectReason.SIGNAL_CLOSE, DisconnectReason.JOIN_FAILURE, DisconnectReason.UNKNOWN_REASON, undefined]) {
        const handlers = handlersFake();
        const transport = createLiveKitTransport(handlers);
        await transport.connect("wss://voice.example.test", "tok-1", encryption);
        room().emit("disconnected", reason);
        expect(handlers.onDisconnected, String(reason)).toHaveBeenCalledExactlyOnceWith("dropped");
        expect(sink()).toBeNull();
      }
    });

    it("tells a drop once, however many times the library says it", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      const connection = room();
      connection.emit("disconnected", DisconnectReason.SIGNAL_CLOSE);
      connection.emit("disconnected", DisconnectReason.SIGNAL_CLOSE);
      expect(handlers.onDisconnected).toHaveBeenCalledTimes(1);
    });

    it("says nothing of an end the person asked for", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      const connection = room();
      // The library reports its own disconnect() on the same event
      connection.disconnect.mockImplementationOnce(async () => connection.emit("disconnected", DisconnectReason.CLIENT_INITIATED));
      await transport.disconnect();
      expect(handlers.onDisconnected).not.toHaveBeenCalled();
      expect(handlers.onHeard).not.toHaveBeenCalled();
    });
  });

  describe("a browser that holds the sound back", () => {
    it("says nothing is blocked when the sound starts at once", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      await vi.waitFor(() => expect(handlers.onAudioBlocked).toHaveBeenCalledWith(false));
      expect(room().startAudio).toHaveBeenCalledTimes(1);
    });

    it("says so when it cannot start, and again when a tap has started it", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      kit.FakeRoom.plan = {
        startAudio: async (blocked) => {
          blocked.canPlaybackAudio = false;
          throw new Error("autoplay refused");
        },
      };
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      await vi.waitFor(() => expect(handlers.onAudioBlocked).toHaveBeenLastCalledWith(true));

      // The library starts the sound on the tap and says its status changed
      room().startAudio.mockImplementationOnce(async () => {
        room().canPlaybackAudio = true;
        room().emit("audioPlaybackChanged", true);
      });
      await transport.startAudio!();
      expect(handlers.onAudioBlocked).toHaveBeenLastCalledWith(false);
    });

    it("follows the library when the status changes on its own", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      await vi.waitFor(() => expect(handlers.onAudioBlocked).toHaveBeenCalled());
      handlers.onAudioBlocked.mockClear();

      room().canPlaybackAudio = false;
      room().emit("audioPlaybackChanged", false);
      expect(handlers.onAudioBlocked).toHaveBeenCalledExactlyOnceWith(true);
    });

    it("is quiet once the connection is over", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1", encryption);
      await vi.waitFor(() => expect(handlers.onAudioBlocked).toHaveBeenCalled());
      handlers.onAudioBlocked.mockClear();
      const connection = room();
      await transport.disconnect();
      connection.emit("audioPlaybackChanged", false);
      expect(handlers.onAudioBlocked).not.toHaveBeenCalled();
    });
  });
});

describe("the encryption of a connection", () => {
  const keys = () => provider.FakeKeyProvider.made[provider.FakeKeyProvider.made.length - 1];
  const mic = () => room().localParticipant.setMicrophoneEnabled;

  beforeEach(() => {
    kit.FakeRoom.made.length = 0;
    kit.FakeRoom.plan = {};
    kit.supported.value = true;
    kit.encryptionSupported.value = true;
    provider.FakeKeyProvider.made.length = 0;
    FakeWorker.made.length = 0;
    vi.stubGlobal("Worker", FakeWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  async function connected(over: Partial<VoiceEpochKey> = {}, handlers = handlersFake()) {
    const transport = createLiveKitTransport(handlers);
    await transport.connect("wss://voice.example.test", "tok-1", { self, key: key(over) });
    return { transport, handlers };
  }

  it.each([undefined, null, {}, { self }, { key: key() }])("is the only kind there is: given %o in its place, nothing is made and nothing is reached", async (nothing) => {
    const transport = createLiveKitTransport(handlersFake());
    const connect = transport.connect as (url: string, token: string, encryption: unknown) => Promise<void>;
    await expect(connect("wss://voice.example.test", "tok-1", nothing)).rejects.toMatchObject({ name: "UnprotectedCallError" });
    await transport.setMicrophone(true);
    expect(kit.FakeRoom.made).toHaveLength(0);
    expect(FakeWorker.made).toHaveLength(0);
  });

  it("gives the room the keys and a worker of this origin, and switches encryption on before it connects", async () => {
    await connected();
    const [worker] = FakeWorker.made;
    expect(worker.url.pathname).toMatch(/lib\/voice\/e2ee\.worker\.ts$/);
    expect(worker.options).toEqual({ type: "module" });
    expect(keys().self).toEqual(self);
    expect(keys().setEpoch).toHaveBeenCalledWith(expect.objectContaining({ epoch: 4 }));
    expect(room().options).toMatchObject({ encryption: { keyProvider: keys(), worker }, publishDefaults: { stopMicTrackOnMute: true, dtx: false } });
    expect(room().setE2EEEnabled).toHaveBeenCalledExactlyOnceWith(true);
    const [installed] = keys().setEpoch.mock.invocationCallOrder;
    const [on] = room().setE2EEEnabled.mock.invocationCallOrder;
    const [connect] = room().connect.mock.invocationCallOrder;
    expect(installed).toBeLessThan(on);
    expect(on).toBeLessThan(connect);
  });

  it("refuses a browser that cannot encrypt, and never goes on without", async () => {
    kit.encryptionSupported.value = false;
    const transport = createLiveKitTransport(handlersFake());
    await expect(transport.connect("wss://voice.example.test", "tok-1", { self, key: key() })).rejects.toThrow("cannot make encrypted calls");
    expect(kit.FakeRoom.made).toHaveLength(0);
    expect(FakeWorker.made).toHaveLength(0);
  });

  it("does not connect when encryption cannot be switched on", async () => {
    const transport = createLiveKitTransport(handlersFake());
    vi.stubGlobal("Worker", class {
      constructor() {
        throw new Error("no workers here");
      }
    });
    await expect(transport.connect("wss://voice.example.test", "tok-1", { self, key: key() })).rejects.toThrow("no workers here");
    expect(kit.FakeRoom.made).toHaveLength(0);
    await transport.disconnect();
    expect(keys().dispose).toHaveBeenCalled();
  });

  it("tells the keys which device everyone in the room is on, the ones there before and the ones who come", async () => {
    kit.FakeRoom.plan = {
      connect: async (joining) => void joining.remoteParticipants.set("bob", { identity: "bob", metadata: "desk" }),
    };
    await connected();
    expect(keys().setPeer).toHaveBeenCalledWith("bob", "desk");

    room().emit("participantConnected", { identity: "carol", metadata: "tablet" });
    expect(keys().setPeer).toHaveBeenLastCalledWith("carol", "tablet");
    room().emit("participantMetadataChanged", "tablet", { identity: "carol", metadata: "watch" });
    expect(keys().setPeer).toHaveBeenLastCalledWith("carol", "watch");
    room().emit("participantDisconnected", { identity: "carol" });
    expect(keys().removePeer).toHaveBeenCalledWith("carol");
    keys().setPeer.mockClear();
    room().emit("reconnected");
    expect(keys().setPeer).toHaveBeenCalledExactlyOnceWith("bob", "desk");
  });

  it("plays a track only when its publication is encrypted", async () => {
    await connected();
    const clear = remoteTrack();
    room().emit("trackSubscribed", clear, { isEncrypted: false }, { identity: "bob", metadata: "desk" });
    expect(clear.attach).not.toHaveBeenCalled();
    room().emit("trackSubscribed", remoteTrack(), { isEncrypted: true }, { identity: "bob", metadata: "desk" });
    expect(sink()!.querySelectorAll("audio")).toHaveLength(1);
  });

  it("closes the microphone on a key that blocks this device, and opens it again only on one that does not", async () => {
    const { transport } = await connected();
    await transport.setMicrophone(true);

    for (const forbidding of [key({ blocked: "owed_removal" }), key({ epoch: 5, blocked: "uncertified_device" }), key({ epoch: 6, devices: [{ userId: "alice", deviceId: "other" }] })]) {
      mic().mockClear();
      await transport.rekey(forbidding);
      expect(room().localParticipant.isMicrophoneEnabled).toBe(false);
      expect(keys().setEpoch).toHaveBeenLastCalledWith(forbidding, { now: true });
      await expect(transport.setMicrophone(true)).rejects.toThrow("may not send");
      expect(mic()).not.toHaveBeenCalledWith(true);
      // Muting is never refused
      await transport.setMicrophone(false);
    }

    mic().mockClear();
    await transport.rekey(key({ epoch: 7 }));
    expect(mic()).not.toHaveBeenCalled();
    await transport.setMicrophone(true);
    expect(mic().mock.calls).toEqual([[true]]);
  });

  it("closes the microphone again when the key that forbids it came while the browser was opening it", async () => {
    const { transport } = await connected();
    let open!: () => void;
    mic().mockImplementationOnce(() => new Promise<void>((resolve) => (open = resolve)));
    const opening = transport.setMicrophone(true);
    await transport.rekey(key({ blocked: "owed_removal" }));
    open();
    await opening;
    expect(mic().mock.calls.at(-1)).toEqual([false]);
  });

  it("starts a blocked connection with the microphone refused", async () => {
    const { transport } = await connected({ blocked: "owed_removal" });
    await expect(transport.setMicrophone(true)).rejects.toThrow("may not send");
    expect(mic()).not.toHaveBeenCalled();
  });

  it("does not go back to an older epoch of the same group, and does follow a group started again", async () => {
    const { transport } = await connected();
    keys().setEpoch.mockClear();
    await transport.rekey(key({ epoch: 3, blocked: "owed_removal" }));
    expect(keys().setEpoch).not.toHaveBeenCalled();
    await transport.setMicrophone(true);
    await transport.rekey(key({ groupId: "g2", epoch: 1 }));
    // An open microphone waits until the others have the key, a closed one has nobody to wait for
    expect(keys().setEpoch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ groupId: "g2" }), { now: false });
    await transport.setMicrophone(false);
    await transport.rekey(key({ groupId: "g2", epoch: 2 }));
    expect(keys().setEpoch).toHaveBeenLastCalledWith(expect.objectContaining({ epoch: 2 }), { now: true });
  });

  it("closes the microphone and takes away the key when no key is good any more", async () => {
    const { transport } = await connected();
    await transport.setMicrophone(true);
    await transport.suspend();
    expect(room().localParticipant.isMicrophoneEnabled).toBe(false);
    expect(keys().suspend).toHaveBeenCalledTimes(1);
  });

  it("does not open the microphone on a key that was taken away, also when that was before the connection was made", async () => {
    const { transport } = await connected();
    await transport.suspend();
    await expect(transport.setMicrophone(true)).rejects.toThrow("may not send");
    await transport.rekey(key({ epoch: 5 }));
    await transport.setMicrophone(true);
    expect(room().localParticipant.isMicrophoneEnabled).toBe(true);

    const early = createLiveKitTransport(handlersFake());
    const connecting = early.connect("wss://voice.example.test", "tok-1", encryption);
    await early.suspend();
    await connecting;
    expect(keys().suspend).toHaveBeenCalledTimes(1);
    expect(keys().setEpoch.mock.invocationCallOrder[0]).toBeLessThan(keys().suspend.mock.invocationCallOrder[0]);
    await expect(early.setMicrophone(true)).rejects.toThrow("may not send");
    expect(mic()).not.toHaveBeenCalledWith(true);
  });

  it("mutes a track that is on its way to the server when the microphone is not to be open", async () => {
    const { transport } = await connected();
    const track = { mute: vi.fn(async () => {}), on: vi.fn() };
    const opening = transport.setMicrophone(true);
    room().localParticipant.emit("localSenderCreated", {}, track);
    expect(track.mute).not.toHaveBeenCalled();
    await transport.setMicrophone(false);
    expect(track.mute).toHaveBeenCalledTimes(1);
    await opening;
    expect(room().localParticipant.isMicrophoneEnabled).toBe(false);
  });

  it("refuses a connection the server gave another name, before anything is published", async () => {
    const handlers = handlersFake();
    const transport = createLiveKitTransport(handlers);
    kit.FakeRoom.plan = { connect: async (joining) => void (joining.localParticipant.identity = "") };
    await expect(transport.connect("wss://voice.example.test", "tok-1", { self, key: key() })).rejects.toMatchObject({ name: "UnprotectedCallError" });
    expect(handlers.onPresent).not.toHaveBeenCalled();
    await transport.disconnect();
    expect(room().disconnect).toHaveBeenCalled();
  });

  it("ends the call, once, when the library says that its sound is not protected", async () => {
    const { handlers } = await connected();
    const failing = room();
    const unprotected = Object.assign(new Error("nothing encrypts"), { name: "UnprotectedCallError" });
    failing.emit("encryptionError", unprotected);
    failing.emit("encryptionError", unprotected);
    expect(handlers.onDisconnected).toHaveBeenCalledExactlyOnceWith("unprotected");
    expect(failing.disconnect).toHaveBeenCalledTimes(1);
    expect(keys().dispose).toHaveBeenCalled();
    expect(handlers.onKeyNeeded).not.toHaveBeenCalled();
  });

  it("does not connect when the sound turns out not to be protected meanwhile", async () => {
    const transport = createLiveKitTransport(handlersFake());
    kit.FakeRoom.plan = {
      connect: async (joining) => {
        joining.emit("encryptionError", Object.assign(new Error("refused"), { name: "UnprotectedCallError" }));
        await new Promise(() => {});
      },
    };
    await expect(transport.connect("wss://voice.example.test", "tok-1", { self, key: key() })).rejects.toMatchObject({ name: "UnprotectedCallError" });
    await transport.disconnect();
  });

  it("says who is connected, from the start and as they come and go", async () => {
    kit.FakeRoom.plan = { connect: async (joining) => void joining.remoteParticipants.set("bob", { identity: "bob", metadata: "desk" }) };
    const { handlers } = await connected();
    expect(handlers.onPresent).toHaveBeenLastCalledWith(["bob"]);
    room().remoteParticipants.set("mallory", { identity: "mallory" });
    room().emit("participantConnected", { identity: "mallory" });
    expect(handlers.onPresent).toHaveBeenLastCalledWith(["bob", "mallory"]);
    room().remoteParticipants.delete("bob");
    room().emit("participantDisconnected", { identity: "bob" });
    expect(handlers.onPresent).toHaveBeenLastCalledWith(["mallory"]);
  });

  it("keeps a deafened person deaf when the browser starts the sound", async () => {
    const { transport } = await connected();
    const bob = remoteTrack();
    room().emit("trackSubscribed", bob, { isEncrypted: true }, { identity: "bob", metadata: "desk" });
    transport.setDeafened(true);
    // The library unmutes every element when it starts the sound
    room().startAudio.mockImplementationOnce(async () => void (bob.elements[0].muted = false));
    await transport.startAudio!();
    expect(bob.elements[0].muted).toBe(true);
  });

  describe("who is speaking", () => {
    let audio: FakeAudio;
    const loud = async (track: unknown, amplitude: number) => {
      audio.loudness.set(track, amplitude);
      await vi.advanceTimersByTimeAsync(1_000);
    };
    beforeEach(() => {
      vi.useFakeTimers();
      audio = stubAudio();
    });

    it("is measured here, from the open microphone and from each person's sound, and is not the library's word", async () => {
      const { transport, handlers } = await connected();
      const local = room().localParticipant;
      const own = { constraints: {}, mediaStreamTrack: audioTrack("mic"), mute: vi.fn(async () => {}), on: vi.fn() };
      local.microphone = own;
      const bob = { ...remoteTrack(), mediaStreamTrack: audioTrack("bob") };
      room().emit("trackSubscribed", bob, { isEncrypted: true }, { identity: "bob", metadata: "desk" });
      const opening = transport.setMicrophone(true);
      local.emit("localSenderCreated", {}, own);
      await opening;

      local.emit("isSpeakingChanged", true);
      expect(handlers.onHeard).not.toHaveBeenCalled();
      await loud(own.mediaStreamTrack, 0.2);
      await loud(bob.mediaStreamTrack, 0.2);
      expect(handlers.onHeard.mock.calls).toEqual([["alice", true], ["bob", true]]);

      // The library moves to another microphone by itself
      const other = audioTrack("headset");
      own.mediaStreamTrack = other;
      own.on.mock.calls.find(([event]) => event === "restarted")![1]();
      expect(audio.measured()).toContain(other);
      await transport.setMicrophone(false);
      expect(audio.measured()).toEqual([bob.mediaStreamTrack]);
      room().emit("trackUnsubscribed", bob, {}, { identity: "bob" });
      expect(handlers.onHeard).toHaveBeenLastCalledWith("bob", false);
      expect(audio.measured()).toEqual([]);
    });

    it("is measured of nobody whose track is not encrypted, and by nothing once the connection is over", async () => {
      const { transport } = await connected();
      room().emit("trackSubscribed", { ...remoteTrack(), mediaStreamTrack: audioTrack("clear") }, { isEncrypted: false }, { identity: "bob" });
      expect(audio.measured()).toEqual([]);
      room().emit("trackSubscribed", { ...remoteTrack(), mediaStreamTrack: audioTrack("bob") }, { isEncrypted: true }, { identity: "bob" });
      await transport.disconnect();
      expect(audio.measured()).toEqual([]);
      expect(audio.contexts.map((context) => context.state)).toEqual(["closed"]);
    });
  });

  it("says a key is needed when a sound does not open, and not for every frame", async () => {
    const { handlers } = await connected();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10_000);
    room().emit("encryptionError", new Error("MissingKey: missing key at index 5 for participant bob"));
    room().emit("encryptionError", new Error("InvalidKey: Decryption failed"));
    expect(handlers.onKeyNeeded).toHaveBeenCalledTimes(1);
    vi.setSystemTime(13_000);
    room().emit("encryptionError", new Error("InternalError: something else"));
    expect(handlers.onKeyNeeded).toHaveBeenCalledTimes(1);
    room().emit("encryptionError", new Error("InvalidKey: Decryption failed"));
    expect(handlers.onKeyNeeded).toHaveBeenCalledTimes(2);
  });

  it("lets the worker and the keys go with the connection, however it ends", async () => {
    const left = await connected();
    await left.transport.disconnect();
    expect(FakeWorker.made[0].terminate).toHaveBeenCalledTimes(1);
    expect(provider.FakeKeyProvider.made[0].dispose).toHaveBeenCalledTimes(1);

    await connected();
    room().emit("disconnected", DisconnectReason.SIGNAL_CLOSE);
    expect(FakeWorker.made[1].terminate).toHaveBeenCalledTimes(1);
    expect(provider.FakeKeyProvider.made[1].dispose).toHaveBeenCalledTimes(1);
  });
});

describe("why the media client let go", () => {
  it("puts its reasons into the three the interface knows", () => {
    expect(dropReason(kit.exports, DisconnectReason.DUPLICATE_IDENTITY)).toBe("replaced");
    expect(dropReason(kit.exports, DisconnectReason.PARTICIPANT_REMOVED)).toBe("removed");
    expect(dropReason(kit.exports, DisconnectReason.ROOM_DELETED)).toBe("removed");
    expect(dropReason(kit.exports, DisconnectReason.MIGRATION)).toBe("dropped");
    expect(dropReason(kit.exports, undefined)).toBe("dropped");
  });
});
