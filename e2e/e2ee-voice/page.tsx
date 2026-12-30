// The page of the call check (e2e/e2ee-voice.mjs). For a member it is the server's page as the app draws it, with the real device, the
// real call and the real media client. With `?tools` it draws nothing and hands the script what somebody who does not play by the
// rules has: a client that publishes in the clear, one that keeps an old key, and a listener with no key who looks at the frames.
import { createRoot } from "react-dom/client";
import type { RemoteTrack, Room as MediaRoom } from "livekit-client";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import { PanelTrack } from "@/components/chat/Panels";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import DirectProvider from "@/components/direct/DirectProvider";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { E2eeClient } from "@/lib/e2ee/client";
import { createSpeakingMeter } from "@/lib/voice/levels";
import type { VoiceEpochKey } from "@/lib/voice/types";
import { CHANNELS, GENERAL, LOUNGE, PEOPLE, personOf, SERVER } from "./ids";

/** What the script asks of a page through `window.check`. */
declare global {
  interface Window {
    check: Record<string, (...args: never[]) => unknown>;
  }
}

// Every peer connection the page makes, for what it negotiated and for the number its sound goes out under
const peers: RTCPeerConnection[] = [];
const NativePeer = window.RTCPeerConnection;
// A browser without calls has none, and the page is shown as the person there would see it
if (NativePeer) {
  window.RTCPeerConnection = class extends NativePeer {
    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      peers.push(this);
    }
  };
}

// Every microphone the browser has handed out, to see that it was asked for and that it is let go of
const microphones: MediaStreamTrack[] = [];
const devices = navigator.mediaDevices;
if (devices) {
  const ask = devices.getUserMedia.bind(devices);
  devices.getUserMedia = async (constraints) => {
    const stream = await ask(constraints);
    microphones.push(...stream.getAudioTracks());
    return stream;
  };
}

const person = personOf(document.cookie);
const me = PEOPLE[person];

/** The microphone's stream on the wire: its number, and the header extensions the page offered. */
async function outgoing() {
  for (const peer of peers) {
    if (peer.connectionState !== "connected") continue;
    const reports: { type: string; kind?: string; ssrc?: number }[] = [];
    (await peer.getStats()).forEach((report) => reports.push(report));
    const sound = reports.find((report) => report.type === "outbound-rtp" && report.kind === "audio");
    if (sound) return { ssrc: sound.ssrc!, extensions: (peer.localDescription?.sdp ?? "").split("\r\n").filter((line) => line.startsWith("a=extmap:")) };
  }
  return null;
}

/** The microphone gives silence, or sound again, while it stays open: a browser's own fake one is a tone that never pauses. */
async function silent(on: boolean) {
  for (const peer of peers) for (const { track } of peer.getSenders?.() ?? []) if (track?.kind === "audio") track.enabled = !on;
}

/**
 * Breaks what puts the encryption on a sender, the way it can break in a browser that does it by a script transform. The page's own
 * code is not touched: `transform` is a browser that fails to make one, `chrome` one that gives itself out for Chrome, so that the
 * library reaches for a way that this browser does not have.
 */
function sabotage(how: "transform" | "chrome") {
  if (how === "chrome") {
    const agent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
    Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => agent });
    return;
  }
  const Native = window.RTCRtpScriptTransform;
  window.RTCRtpScriptTransform = class extends Native {
    constructor(worker: Worker, options?: { kind?: string }, transfer?: Transferable[]) {
      if (options?.kind === "encode") throw new Error("no transform for a sender (the check's doing)");
      super(worker, options, transfer);
    }
  };
}

/** What every page answers: how many microphones it was given, and how many are still open. */
const common = { outgoing, silent, sabotage, microphones: () => ({ given: microphones.length, open: microphones.filter((track) => track.readyState === "live").length }) };

// ---- a member's page ----

function member() {
  const inPath = /^\/servers\/[^/]+\/([^/?]+)/.exec(window.location.pathname)?.[1];
  const everyone = Object.values(PEOPLE).map(({ id, name }) => ({ id, name, avatarId: null }));
  window.check = common as Window["check"];
  createRoot(document.getElementById("root")!).render(
    <I18nProvider lang="en">
      <DebugProvider>
        <BlocksProvider initial={[]}>
          <DirectProvider initialUnread={0}>
            <PresenceProvider>
              <PanelTrack className="server-chat-page has-panels" initial="chat">
                <E2eeProvider enabled profile={me.id}>
                  <EncryptedServerWorkspace
                    key={SERVER}
                    serverId={SERVER}
                    header={<h1>Crew</h1>}
                    initialChannels={CHANNELS}
                    channelId={inPath ?? GENERAL}
                    currentMember={{ id: `member-${me.id}-${SERVER}`, role: me.role, user: { id: me.id, name: me.name, avatarId: null } }}
                    isRestricted={false}
                    initialMembers={everyone}
                    initialRoles={Object.fromEntries(Object.values(PEOPLE).map(({ id, role }) => [id, role]))}
                    initialUnread={{}}
                    otherMentions={0}
                    voiceAvailable
                  />
                </E2eeProvider>
              </PanelTrack>
            </PresenceProvider>
          </DirectProvider>
        </BlocksProvider>
      </DebugProvider>
    </I18nProvider>,
  );
}

// ---- the tools ----

interface Frame {
  from: string;
  size: number;
  /** The last two bytes of an encrypted frame: the length of the nonce before them, and the place of the key. */
  tail: number[];
  /** The whole frame, to find one that is sent twice. */
  bytes: string;
}

function tools() {
  let client: E2eeClient;
  const rooms: MediaRoom[] = [];
  const heard: Set<string>[] = [];
  const frames: Frame[][] = [];
  const kept: VoiceEpochKey[] = [];
  /** Frames taken from the call as they were sent, and whether they are being sent again. */
  let recorded: Uint8Array<ArrayBuffer>[] = [];
  let playing = false;
  /** Whether the library said of any connection here that its sound would not be protected. */
  let refused = false;

  /** A room that keeps count of whom it hears, by the sound that comes out. */
  const open = async (options: object, onTrack?: (track: RemoteTrack, from: string, at: number) => void) => {
    const { Room, RoomEvent } = await import("livekit-client");
    const room = new Room({ ...options, publishDefaults: { dtx: false } });
    const at = rooms.push(room) - 1;
    heard[at] = new Set();
    frames[at] = [];
    const meter = createSpeakingMeter((userId, speaking) => {
      if (speaking) heard[at].add(userId);
    });
    room.on(RoomEvent.EncryptionError, (error) => {
      if (error.name === "UnprotectedCallError") refused = true;
    });
    room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      onTrack?.(track, participant.identity, at);
      // A remote track gives sound to a meter only while an element plays it
      document.body.appendChild(track.attach());
      meter.watch(participant.identity, track.mediaStreamTrack);
    });
    return { room, at };
  };

  window.check = {
    ...common,
    /** This person's device, set up unless this browser has it already, and asking into the server's group; true once it is in. */
    device: async () => {
      if (!client) {
        client = await E2eeClient.open({ enabled: true, profile: me.id });
        if (client.state === "setup") {
          await client.beginSetup();
          await client.completeSetup(true);
        }
      }
      return (await client.channels.open(SERVER, { members: Object.values(PEOPLE).map(({ id }) => id), closed: [] })).joined;
    },
    deviceId: () => client.deviceId,
    /** The key of the call for the epoch now, kept in the page: it cannot leave it. */
    keepKey: async () => {
      const { groupId } = await client.channels.open(SERVER, { members: [], closed: [] });
      const key = await client.voiceKey(groupId!, LOUNGE);
      return { at: kept.push(key) - 1, epoch: key.epoch, blocked: key.blocked ?? null };
    },
    /** Joins through the app's own route, with whatever body. */
    join: async (body: unknown) => {
      const res = await fetch(`/api/servers/${SERVER}/channels/${LOUNGE}/voice`, {
        method: "POST",
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, ...(await res.json()) };
    },
    leave: async () => (await fetch(`/api/servers/${SERVER}/channels/${LOUNGE}/voice`, { method: "DELETE" })).status,
    /** Connects and speaks with no encryption at all. */
    plain: async (url: string, token: string, speak = true) => {
      const { room, at } = await open({});
      await room.connect(url, token);
      if (speak) await room.localParticipant.setMicrophoneEnabled(true);
      return at;
    },
    /** Connects and speaks with one key and never takes another. */
    stale: async (url: string, token: string, keyAt: number) => {
      const { VoiceKeyProvider } = await import("@/lib/voice/key-provider");
      const keyProvider = new VoiceKeyProvider({ userId: me.id, deviceId: client.deviceId });
      await keyProvider.setEpoch(kept[keyAt]);
      const worker = new Worker(new URL("../../src/lib/voice/e2ee.worker.ts", import.meta.url), { type: "module" });
      const { room, at } = await open({ encryption: { keyProvider, worker } });
      const { RoomEvent } = await import("livekit-client");
      const seen = () => room.remoteParticipants.forEach((other) => void keyProvider.setPeer(other.identity, other.metadata));
      room.on(RoomEvent.ParticipantConnected, seen);
      await room.setE2EEEnabled(true);
      await room.connect(url, token);
      seen();
      await room.localParticipant.setMicrophoneEnabled(true);
      return at;
    },
    /** Listens with no key and keeps every encoded frame it is sent. */
    spy: async (url: string, token: string) => {
      const { room, at } = await open({}, (track, from, index) => {
        // Not in TypeScript's library: Chromium's own way to the encoded frames
        const receiver = track.receiver as unknown as { createEncodedStreams: () => { readable: ReadableStream<{ data: ArrayBuffer }>; writable: WritableStream } };
        const { readable, writable } = receiver.createEncodedStreams();
        const look = new TransformStream<{ data: ArrayBuffer }, { data: ArrayBuffer }>({
          transform: (frame, onward) => {
            const bytes = new Uint8Array(frame.data);
            frames[index].push({ from, size: bytes.length, tail: [...bytes.slice(-2)], bytes: String.fromCharCode(...bytes) });
            onward.enqueue(frame);
          },
        });
        void readable.pipeThrough(look).pipeTo(writable).catch(() => {});
      });
      await room.connect(url, token, { rtcConfig: { encodedInsertableStreams: true } as RTCConfiguration });
      return at;
    },
    /** Keeps the frames of one person since the last look, as the media server could. */
    record: (at: number, from: string) => {
      recorded = frames[at].splice(0).filter((frame) => frame.from === from).map((frame) => Uint8Array.from(frame.bytes, (letter) => letter.charCodeAt(0)));
      return recorded.length;
    },
    /**
     * Connects under another member's name and sends, in place of its own encrypted frames, the recorded ones: once through, from
     * `play` on. It is what a media server does that plays a recording into the call.
     */
    impostor: async (url: string, token: string, keyAt: number, self: { userId: string; deviceId: string }) => {
      const { VoiceKeyProvider } = await import("@/lib/voice/key-provider");
      const keyProvider = new VoiceKeyProvider(self);
      await keyProvider.setEpoch(kept[keyAt]);
      const worker = new Worker(new URL("../../src/lib/voice/e2ee.worker.ts", import.meta.url), { type: "module" });
      const post = worker.postMessage.bind(worker) as (message: unknown, transfer?: Transferable[]) => void;
      worker.postMessage = ((message: { kind?: string; data: { readableStream: ReadableStream; writableStream: WritableStream } }, transfer?: Transferable[]) => {
        if (message.kind !== "encode") return post(message, transfer);
        const swap = new TransformStream<{ data: ArrayBuffer }, { data: ArrayBuffer }>({
          transform: (frame, onward) => {
            const next = playing ? recorded.shift() : undefined;
            if (!next) return;
            frame.data = next.buffer;
            onward.enqueue(frame);
          },
        });
        void swap.readable.pipeTo(message.data.writableStream).catch(() => {});
        const { readableStream } = message.data;
        post({ ...message, data: { ...message.data, writableStream: swap.writable } }, [readableStream, swap.writable]);
      }) as Worker["postMessage"];
      playing = false;
      const { room, at } = await open({ encryption: { keyProvider, worker } });
      await room.setE2EEEnabled(true);
      await room.connect(url, token);
      await room.localParticipant.setMicrophoneEnabled(true);
      return at;
    },
    play: () => {
      playing = true;
    },
    /** The frames since the last look. */
    frames: (at: number) => frames[at].splice(0),
    /** Whom the room has heard since the last look. */
    heard: (at: number) => {
      const names = [...heard[at]];
      heard[at].clear();
      return names;
    },
    refused: () => refused,
    connected: (at: number) => rooms[at].state === "connected",
    close: (at: number) => rooms[at].disconnect(),
  } as Window["check"];
}

if (new URLSearchParams(window.location.search).has("tools")) tools();
else member();
