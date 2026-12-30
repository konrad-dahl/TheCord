import type { Participant, Room } from "livekit-client";
import type { VoiceKeyProvider } from "./key-provider";
import type { VoiceDrop, VoiceTransport, VoiceTransportFactory } from "./transport";
import type { VoiceDevice, VoiceEpochKey } from "./types";

/**
 * The one place the media client (livekit-client) is bound to the interface in transport.ts. The library is loaded by
 * connect(), when someone joins a room, so no page carries it until then (and a server render never touches it).
 *
 * Nothing here polls: the library tells what happens (a track arrives, someone speaks, the connection ends), and this
 * file passes it on. What it keeps is the audio elements the others' sound plays through, which it adds when a track
 * arrives and removes when it goes.
 *
 * A connection made with encryption encrypts every frame in a worker (e2ee.worker.ts) with keys made in
 * key-provider.ts. Nothing of that is loaded or set for a connection made without.
 */

type LiveKit = typeof import("livekit-client");

/**
 * Why the media client let go, in the words the interface uses. A reason the interface does nothing special for is a
 * plain drop, which it answers with a new try.
 */
export function dropReason(kit: Pick<LiveKit, "DisconnectReason">, reason: number | undefined): VoiceDrop {
  const { DisconnectReason } = kit;
  switch (reason) {
    case DisconnectReason.DUPLICATE_IDENTITY:
      return "replaced";
    case DisconnectReason.PARTICIPANT_REMOVED:
    case DisconnectReason.ROOM_DELETED:
      return "removed";
    default:
      return "dropped";
  }
}

/** How often, at most, the interface is told that a key is missing. */
const KEY_NEEDED_EVERY_MS = 2_000;

/** Whether this device may send with this key. */
function maySend(key: VoiceEpochKey, sender: VoiceDevice): boolean {
  return !key.blocked && key.devices.some((device) => device.userId === sender.userId && device.deviceId === sender.deviceId);
}

export const createLiveKitTransport: VoiceTransportFactory = (handlers) => {
  let room: Room | null = null;
  let closed = false;
  // Set when connect has succeeded: before it, a failure is the rejection of connect and nothing else
  let connected = false;
  let deafened = false;
  // The page's own element for the sound, so it is removed with the connection and never left in the page
  let sink: HTMLElement | null = null;
  const playing = new Map<object, HTMLMediaElement>();
  // Of an encrypted connection: this device, the newest key it was given, and what turns that key into sound
  // Not named `self`: a bundler may write the worker's address below against the global of that name
  let device: VoiceDevice | null = null;
  let epochKey: VoiceEpochKey | null = null;
  let keys: VoiceKeyProvider | null = null;
  let cryptor: Worker | null = null;
  let keyNeededAt = 0;

  const releaseKeys = () => {
    keys?.dispose();
    keys = null;
    cryptor?.terminate();
    cryptor = null;
  };

  const removeElements = () => {
    for (const element of playing.values()) element.remove();
    playing.clear();
    sink?.remove();
    sink = null;
  };

  const transport: VoiceTransport = {
    async connect(url, token, encryption) {
      device = encryption?.self ?? null;
      epochKey = encryption?.key ?? null;
      const kit = await import("livekit-client");
      // Left while the library loaded
      if (closed) throw new Error("The connection was closed before it started");
      if (!kit.isBrowserSupported()) throw new Error("This browser cannot make calls");

      let encrypted: { keyProvider: VoiceKeyProvider; worker: Worker } | undefined;
      if (encryption) {
        if (!kit.isE2EESupported()) throw new Error("This browser cannot make encrypted calls");
        const { VoiceKeyProvider } = await import("./key-provider");
        if (closed) throw new Error("The connection was closed before it started");
        keys = new VoiceKeyProvider(encryption.self);
        await keys.setEpoch(epochKey!);
        if (closed) throw new Error("The connection was closed before it started");
        cryptor = new Worker(new URL("./e2ee.worker.ts", import.meta.url), { type: "module" });
        encrypted = { keyProvider: keys, worker: cryptor };
      }

      const { Room: MediaRoom, RoomEvent, ParticipantEvent, Track } = kit;
      const next = new MediaRoom({
        // Sound only: no video layers to fit to the screen and none to pause
        adaptiveStream: false,
        dynacast: false,
        audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        // Muting stops the capture, so the browser's recording mark goes out with it, which is what a muted person expects
        // An encrypted call sends at one rate through speech and silence, so no discontinuous transmission there
        publishDefaults: { stopMicTrackOnMute: true, dtx: !encrypted },
        ...(encrypted && { encryption: encrypted }),
      });
      room = next;

      const seen = (participant: Participant) => void keys?.setPeer(participant.identity, participant.metadata).catch(() => {});

      sink = document.createElement("div");
      sink.hidden = true;
      sink.setAttribute("data-voice-sound", "");
      document.body.appendChild(sink);

      next.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (track.kind !== Track.Kind.Audio || !sink) return;
        if (encrypted) {
          // A track the server calls unencrypted is not played here, and the worker drops its frames as well
          if (!publication.isEncrypted) return;
          seen(participant);
        }
        const element = track.attach();
        element.muted = deafened;
        sink.appendChild(element);
        playing.set(track, element);
      });
      next.on(RoomEvent.TrackUnsubscribed, (track) => {
        for (const element of track.detach()) element.remove();
        playing.delete(track);
      });
      next.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (!closed) handlers.onAudioBlocked?.(!next.canPlaybackAudio);
      });
      next.on(RoomEvent.Disconnected, (reason) => {
        // A connect that fails rejects, and that is the one thing the interface hears of it; the drop is only for a
        // connection that was up
        if (closed || room !== next || !connected) return;
        closed = true;
        room = null;
        removeElements();
        releaseKeys();
        next.removeAllListeners();
        handlers.onDisconnected(dropReason(kit, reason));
      });
      next.localParticipant.on(ParticipantEvent.IsSpeakingChanged, (speaking) => handlers.onSpeaking(speaking));
      if (encrypted) {
        next.on(RoomEvent.ParticipantConnected, seen);
        next.on(RoomEvent.ParticipantMetadataChanged, (_before, participant) => seen(participant));
        next.on(RoomEvent.ParticipantDisconnected, (participant) => keys?.removePeer(participant.identity));
        next.on(RoomEvent.Reconnected, () => next.remoteParticipants.forEach(seen));
        next.on(RoomEvent.EncryptionError, (error) => {
          if (closed || !/MissingKey|InvalidKey/.test(error.message) || Date.now() - keyNeededAt < KEY_NEEDED_EVERY_MS) return;
          keyNeededAt = Date.now();
          handlers.onKeyNeeded?.();
        });
        // Before connect, so nothing is published or asked for in the clear
        await next.setE2EEEnabled(true);
        if (closed) throw new Error("The connection was closed before it started");
      }

      await next.connect(url, token);
      if (closed) throw new Error("The connection was closed before it started");
      connected = true;
      // The people who were in the room already are not announced
      if (encrypted) next.remoteParticipants.forEach(seen);
      // The tap that joined may still count for the browser, and then the sound starts here; when it does not, the
      // interface is told to ask for a tap. Not waited for: the person is in the room either way.
      void next
        .startAudio()
        .catch(() => {})
        .then(() => {
          if (!closed) handlers.onAudioBlocked?.(!next.canPlaybackAudio);
        });
    },

    async rekey(key) {
      if (!device) throw new Error("This connection is not encrypted");
      // An answer that was overtaken by a newer one
      if (epochKey && key.groupId === epochKey.groupId && key.epoch < epochKey.epoch) return;
      epochKey = key;
      // The microphone first: a device that may not send does not wait for the keys to be installed
      const closing = maySend(key, device) ? undefined : room?.localParticipant.setMicrophoneEnabled(false);
      await Promise.all([closing, keys?.setEpoch(key)]);
    },

    async setMicrophone(open) {
      const current = room;
      if (!current) return;
      const refused = () => open && !!device && !!epochKey && !maySend(epochKey, device);
      if (refused()) throw new Error("This device may not send in this room now");
      await current.localParticipant.setMicrophoneEnabled(open);
      // The key that forbids it can arrive while the browser was asking for the microphone
      if (refused()) await current.localParticipant.setMicrophoneEnabled(false);
    },

    setDeafened(value) {
      deafened = value;
      for (const element of playing.values()) element.muted = value;
    },

    async startAudio() {
      await room?.startAudio();
      if (room) handlers.onAudioBlocked?.(!room.canPlaybackAudio);
    },

    async disconnect() {
      closed = true;
      const current = room;
      room = null;
      removeElements();
      if (!current) {
        releaseKeys();
        return;
      }
      // The handlers hear nothing of an end the person asked for
      current.removeAllListeners();
      current.localParticipant.removeAllListeners();
      try {
        await current.disconnect();
      } finally {
        releaseKeys();
      }
    },
  };
  return transport;
};
