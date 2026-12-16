// The binding of the media client to the interface: what it asks the library for, how a drop is told, how the others'
// sound is played and stopped, and what it does about a browser that will not start the sound. The library is a
// stand-in that records what it is asked and lets a test make it say things; no media server and no microphone are used.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceTransportHandlers } from "@/lib/voice/transport";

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
    setMicrophoneEnabled = vi.fn<(open: boolean) => Promise<void>>(async () => {});
  }

  class FakeRoom extends Emitter {
    static made: FakeRoom[] = [];
    /** What the next room made does on its connect and its startAudio, once, in place of the plain success. */
    static plan: { connect?: (room: FakeRoom) => Promise<void>; startAudio?: (room: FakeRoom) => Promise<void> } = {};
    localParticipant = new FakeParticipant();
    canPlaybackAudio = true;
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
    exports: {
      Room: FakeRoom,
      RoomEvent: {
        TrackSubscribed: "trackSubscribed",
        TrackUnsubscribed: "trackUnsubscribed",
        AudioPlaybackStatusChanged: "audioPlaybackChanged",
        Disconnected: "disconnected",
      },
      ParticipantEvent: { IsSpeakingChanged: "isSpeakingChanged" },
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
}));

import { createLiveKitTransport, dropReason } from "@/lib/voice/livekit-transport";
import { createVoiceTransport } from "@/lib/voice/transport";

const { DisconnectReason } = kit.exports;

function handlersFake() {
  return {
    onSpeaking: vi.fn(),
    onDisconnected: vi.fn(),
    onAudioBlocked: vi.fn(),
  } satisfies VoiceTransportHandlers;
}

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

describe("the media client behind the voice interface", () => {
  beforeEach(() => {
    kit.FakeRoom.made.length = 0;
    kit.FakeRoom.plan = {};
    kit.supported.value = true;
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("is what the interface connects with", () => {
    expect(createVoiceTransport).toBe(createLiveKitTransport);
  });

  describe("connecting", () => {
    it("connects to the address with the token, as a room made for sound only", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1");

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
      await expect(transport.connect("wss://voice.example.test", "tok-1")).rejects.toThrow("could not establish");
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
      await expect(transport.connect("wss://voice.example.test", "tok-1")).rejects.toThrow("join failed");
      expect(handlers.onDisconnected).not.toHaveBeenCalled();
    });

    it("rejects in a browser that cannot make calls, without making a room", async () => {
      kit.supported.value = false;
      const transport = createLiveKitTransport(handlersFake());
      await expect(transport.connect("wss://voice.example.test", "tok-1")).rejects.toThrow("cannot make calls");
      expect(kit.FakeRoom.made).toHaveLength(0);
    });

    it("does not connect when the person left while the library was loading", async () => {
      const transport = createLiveKitTransport(handlersFake());
      const pending = transport.connect("wss://voice.example.test", "tok-1");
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

      await transport.connect("wss://voice.example.test", "tok-1");
      await transport.setMicrophone(true);
      await transport.setMicrophone(false);
      expect(room().localParticipant.setMicrophoneEnabled.mock.calls).toEqual([[true], [false]]);
    });

    it("lets the refusal of the browser reach the interface", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1");
      room().localParticipant.setMicrophoneEnabled.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
      await expect(transport.setMicrophone(true)).rejects.toThrow("denied");
    });

    it("passes on when the person starts and stops speaking", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1");

      room().localParticipant.emit("isSpeakingChanged", true);
      room().localParticipant.emit("isSpeakingChanged", false);
      expect(handlers.onSpeaking.mock.calls).toEqual([[true], [false]]);
    });
  });

  describe("the others' sound", () => {
    it("plays the sound of every audio track that arrives, in the page, and takes it out when the track goes", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1");

      const bob = remoteTrack();
      room().emit("trackSubscribed", bob);
      expect(sink()!.querySelectorAll("audio")).toHaveLength(1);
      expect(sink()!.hasAttribute("hidden")).toBe(true);

      room().emit("trackUnsubscribed", bob);
      expect(bob.detach).toHaveBeenCalled();
      expect(sink()!.querySelectorAll("audio")).toHaveLength(0);
    });

    it("plays no video: nobody here is sent any", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1");
      const picture = remoteTrack("video");
      room().emit("trackSubscribed", picture);
      expect(picture.attach).not.toHaveBeenCalled();
    });

    it("stops the sound while the person is deafened, for the tracks there are and for those that come later", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1");
      const bob = remoteTrack();
      room().emit("trackSubscribed", bob);
      expect(bob.elements[0].muted).toBe(false);

      transport.setDeafened(true);
      expect(bob.elements[0].muted).toBe(true);

      const carla = remoteTrack();
      room().emit("trackSubscribed", carla);
      expect(carla.elements[0].muted).toBe(true);

      transport.setDeafened(false);
      expect(bob.elements[0].muted).toBe(false);
      expect(carla.elements[0].muted).toBe(false);
    });

    it("takes every element out of the page, and the room with it, when the connection ends", async () => {
      const transport = createLiveKitTransport(handlersFake());
      await transport.connect("wss://voice.example.test", "tok-1");
      room().emit("trackSubscribed", remoteTrack());
      await transport.disconnect();
      expect(sink()).toBeNull();
      expect(room().disconnect).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the connection ends", () => {
    it("tells a connection that was replaced by another window of the same person", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1");
      room().emit("disconnected", DisconnectReason.DUPLICATE_IDENTITY);
      expect(handlers.onDisconnected).toHaveBeenCalledExactlyOnceWith("replaced");
    });

    it("tells a person the server removed, or whose room was closed", async () => {
      for (const reason of [DisconnectReason.PARTICIPANT_REMOVED, DisconnectReason.ROOM_DELETED]) {
        const handlers = handlersFake();
        const transport = createLiveKitTransport(handlers);
        await transport.connect("wss://voice.example.test", "tok-1");
        room().emit("disconnected", reason);
        expect(handlers.onDisconnected).toHaveBeenCalledExactlyOnceWith("removed");
      }
    });

    it("tells every other end as a drop, which the interface answers with a new try", async () => {
      for (const reason of [DisconnectReason.SERVER_SHUTDOWN, DisconnectReason.STATE_MISMATCH, DisconnectReason.SIGNAL_CLOSE, DisconnectReason.JOIN_FAILURE, DisconnectReason.UNKNOWN_REASON, undefined]) {
        const handlers = handlersFake();
        const transport = createLiveKitTransport(handlers);
        await transport.connect("wss://voice.example.test", "tok-1");
        room().emit("disconnected", reason);
        expect(handlers.onDisconnected, String(reason)).toHaveBeenCalledExactlyOnceWith("dropped");
        expect(sink()).toBeNull();
      }
    });

    it("tells a drop once, however many times the library says it", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1");
      const connection = room();
      connection.emit("disconnected", DisconnectReason.SIGNAL_CLOSE);
      connection.emit("disconnected", DisconnectReason.SIGNAL_CLOSE);
      expect(handlers.onDisconnected).toHaveBeenCalledTimes(1);
    });

    it("says nothing of an end the person asked for", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1");
      const connection = room();
      // The library reports its own disconnect() on the same event
      connection.disconnect.mockImplementationOnce(async () => connection.emit("disconnected", DisconnectReason.CLIENT_INITIATED));
      await transport.disconnect();
      expect(handlers.onDisconnected).not.toHaveBeenCalled();
      expect(handlers.onSpeaking).not.toHaveBeenCalled();
    });

    it("has no speaking left to say after it ended", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1");
      const connection = room();
      await transport.disconnect();
      connection.localParticipant.emit("isSpeakingChanged", true);
      expect(handlers.onSpeaking).not.toHaveBeenCalled();
    });
  });

  describe("a browser that holds the sound back", () => {
    it("says nothing is blocked when the sound starts at once", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1");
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
      await transport.connect("wss://voice.example.test", "tok-1");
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
      await transport.connect("wss://voice.example.test", "tok-1");
      await vi.waitFor(() => expect(handlers.onAudioBlocked).toHaveBeenCalled());
      handlers.onAudioBlocked.mockClear();

      room().canPlaybackAudio = false;
      room().emit("audioPlaybackChanged", false);
      expect(handlers.onAudioBlocked).toHaveBeenCalledExactlyOnceWith(true);
    });

    it("is quiet once the connection is over", async () => {
      const handlers = handlersFake();
      const transport = createLiveKitTransport(handlers);
      await transport.connect("wss://voice.example.test", "tok-1");
      await vi.waitFor(() => expect(handlers.onAudioBlocked).toHaveBeenCalled());
      handlers.onAudioBlocked.mockClear();
      const connection = room();
      await transport.disconnect();
      connection.emit("audioPlaybackChanged", false);
      expect(handlers.onAudioBlocked).not.toHaveBeenCalled();
    });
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
