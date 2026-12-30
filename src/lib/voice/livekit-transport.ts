import type { LocalTrack, Participant, ParticipantEvent, Room, Track, TrackEvent } from "livekit-client";
import type { VoiceKeyProvider } from "./key-provider";
import { createSpeakingMeter, type SpeakingMeter } from "./levels";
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
 * key-provider.ts, and measures who is speaking itself (levels.ts). Nothing of that is loaded or set for a connection made
 * without.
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

// `Track.Source.Microphone` and `TrackEvent.Restarted`: the library's enums are only there once it is loaded
const MICROPHONE = "microphone" as Track.Source;
const RESTARTED = "restarted" as TrackEvent.Restarted;
const SENDER_CREATED = "localSenderCreated" as ParticipantEvent.LocalSenderCreated;
/** The name of the error the patched library reports when it would send sound that nothing protects. */
const UNPROTECTED = "UnprotectedCallError";

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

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
  let meter: SpeakingMeter | null = null;
  let ownTrack: LocalTrack | undefined;
  // Whether the person's microphone is to be open, as the interface said last: an opening that takes its time looks here
  let wanted = false;

  const releaseKeys = () => {
    meter?.close();
    meter = null;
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

  /**
   * Closes the microphone of an encrypted connection. A track that is on its way to the server is not one the library mutes yet
   * (it waits, and gives up after ten seconds), and its sound may already leave: so it is muted here.
   */
  const close = async () => {
    wanted = false;
    const current = room;
    await ownTrack?.mute();
    if (current?.localParticipant.isMicrophoneEnabled) await current.localParticipant.setMicrophoneEnabled(false);
  };

  /** Starting the sound unmutes every element (the library's doing), also for a person who is deafened. */
  const staySilent = () => {
    if (device && deafened) for (const element of playing.values()) element.muted = true;
  };

  /** What the microphone gives is a new track each time it is opened, and when the library moves to another device by itself. */
  const measureOwn = () => {
    if (!meter || !room || !device) return;
    const own = room.localParticipant;
    const track = own.isMicrophoneEnabled ? own.getTrackPublication(MICROPHONE)?.track : undefined;
    if (track) meter.watch(device.userId, track.mediaStreamTrack);
    else meter.unwatch(device.userId);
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
        if (!kit.isE2EESupported()) throw named("EncryptionUnsupportedError", "This browser cannot make encrypted calls");
        const { VoiceKeyProvider } = await import("./key-provider");
        if (closed) throw new Error("The connection was closed before it started");
        keys = new VoiceKeyProvider(encryption.self);
        await keys.setEpoch(epochKey!);
        if (closed) throw new Error("The connection was closed before it started");
        cryptor = new Worker(new URL("./e2ee.worker.ts", import.meta.url), { type: "module" });
        encrypted = { keyProvider: keys, worker: cryptor };
        meter = createSpeakingMeter((userId, speaking) => handlers.onHeard?.(userId, speaking));
      }

      const { Room: MediaRoom, RoomEvent, ParticipantEvent, Track } = kit;
      // Of an encrypted connection: rejects when its sound turns out not to be protected while it is being made
      let giveUp: (error: Error) => void = () => {};
      const unprotected = new Promise<never>((_resolve, reject) => (giveUp = reject));
      unprotected.catch(() => {});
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
      const present = () => {
        if (!closed) handlers.onPresent?.([...next.remoteParticipants.values()].map((participant) => participant.identity));
      };
      /** The connection is over and says why, once. */
      const drop = (reason: VoiceDrop) => {
        closed = true;
        room = null;
        removeElements();
        releaseKeys();
        next.removeAllListeners();
        handlers.onDisconnected(reason);
      };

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
        meter?.watch(participant.identity, track.mediaStreamTrack);
      });
      next.on(RoomEvent.TrackUnsubscribed, (track, _publication, participant) => {
        for (const element of track.detach()) element.remove();
        playing.delete(track);
        meter?.unwatch(participant.identity, track.mediaStreamTrack);
      });
      next.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (!closed) handlers.onAudioBlocked?.(!next.canPlaybackAudio);
      });
      next.on(RoomEvent.Disconnected, (reason) => {
        // A connect that fails rejects, and that is the one thing the interface hears of it; the drop is only for a
        // connection that was up
        if (closed || room !== next || !connected) return;
        drop(dropReason(kit, reason));
      });
      if (!encrypted) next.localParticipant.on(ParticipantEvent.IsSpeakingChanged, (speaking) => handlers.onSpeaking(speaking));
      else {
        next.localParticipant.on(SENDER_CREATED, (_sender, track) => {
          // From here the sound may leave, and the library mutes a track only once the server has taken it in
          ownTrack = track as LocalTrack;
          ownTrack.on(RESTARTED, measureOwn);
          if (!wanted) void ownTrack.mute();
        });
        next.on(RoomEvent.ParticipantConnected, seen);
        for (const change of [RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.Reconnected]) next.on(change, present);
        next.on(RoomEvent.ParticipantMetadataChanged, (_before, participant) => seen(participant));
        next.on(RoomEvent.ParticipantDisconnected, (participant) => keys?.removePeer(participant.identity));
        next.on(RoomEvent.Reconnected, () => next.remoteParticipants.forEach(seen));
        next.on(RoomEvent.EncryptionError, (error) => {
          if (closed) return;
          if (error.name === UNPROTECTED) {
            if (!connected) return giveUp(error);
            drop("unprotected");
            next.localParticipant.removeAllListeners();
            void next.disconnect().catch(() => {});
            return;
          }
          if (!/MissingKey|InvalidKey/.test(error.message) || Date.now() - keyNeededAt < KEY_NEEDED_EVERY_MS) return;
          keyNeededAt = Date.now();
          handlers.onKeyNeeded?.();
        });
        // Before connect, so nothing is published or asked for in the clear
        await next.setE2EEEnabled(true);
        if (closed) throw new Error("The connection was closed before it started");
      }

      await (encrypted ? Promise.race([next.connect(url, token), unprotected]) : next.connect(url, token));
      if (closed) throw new Error("The connection was closed before it started");
      // The name in the token is what the library encrypts under, and the server gave it
      if (encryption && next.localParticipant.identity !== encryption.self.userId) throw named(UNPROTECTED, "The server gave this connection another name");
      connected = true;
      // The people who were in the room already are not announced
      if (encrypted) {
        next.remoteParticipants.forEach(seen);
        present();
      }
      // The tap that joined may still count for the browser, and then the sound starts here; when it does not, the
      // interface is told to ask for a tap. Not waited for: the person is in the room either way.
      void next
        .startAudio()
        .catch(() => {})
        .then(() => {
          staySilent();
          if (!closed) handlers.onAudioBlocked?.(!next.canPlaybackAudio);
        });
    },

    async rekey(key) {
      if (!device) throw new Error("This connection is not encrypted");
      // An answer that was overtaken by a newer one
      if (epochKey && key.groupId === epochKey.groupId && key.epoch < epochKey.epoch) return;
      epochKey = key;
      // The microphone first: a device that may not send does not wait for the keys to be installed
      const allowed = maySend(key, device);
      // Read before it is closed: a microphone that is closed, or about to be, opens on this epoch and not on the one before
      const sending = allowed && !!room?.localParticipant.isMicrophoneEnabled;
      const closing = allowed ? undefined : close();
      await Promise.all([closing, keys?.setEpoch(key, { now: !sending })]);
      measureOwn();
    },

    async suspend() {
      if (!device) throw new Error("This connection is not encrypted");
      await Promise.all([close(), keys?.suspend()]);
      measureOwn();
    },

    async setMicrophone(open) {
      const current = room;
      if (!current) return;
      if (device && !open) {
        await close();
        measureOwn();
        return;
      }
      const refused = () => open && !!device && !!epochKey && !maySend(epochKey, device);
      if (refused()) throw new Error("This device may not send in this room now");
      wanted = open;
      await current.localParticipant.setMicrophoneEnabled(open);
      // While the browser was asking for the microphone, the person may have closed it, or a key have come that forbids it
      if (device && !wanted) await current.localParticipant.setMicrophoneEnabled(false);
      measureOwn();
    },

    setDeafened(value) {
      deafened = value;
      for (const element of playing.values()) element.muted = value;
    },

    async startAudio() {
      meter?.resume();
      await room?.startAudio();
      staySilent();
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
