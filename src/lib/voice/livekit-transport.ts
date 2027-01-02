import type { LocalAudioTrack, LocalTrack, Participant, ParticipantEvent, Room, Track, TrackEvent } from "livekit-client";
import { constraintsFor, DEFAULT_CAPTURE, isMissing, type CaptureChoice } from "./capture";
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
 * Every frame is encrypted in a worker (e2ee.worker.ts) with keys made in key-provider.ts, and who is speaking is measured here
 * (levels.ts). There is no connection without that: the interface can ask for none, and what the server says changes nothing.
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
/** The name of the error in a browser that cannot make these calls at all. */
const UNSUPPORTED = "EncryptionUnsupportedError";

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
  // This device, the newest key it was given, and what turns that key into sound.
  // Not named `self`: a bundler may write the worker's address below against the global of that name
  let device: VoiceDevice | null = null;
  let epochKey: VoiceEpochKey | null = null;
  // The key held is not good and there is no other: nothing is sent until the next one
  let suspended = false;
  let keys: VoiceKeyProvider | null = null;
  let cryptor: Worker | null = null;
  let keyNeededAt = 0;
  let meter: SpeakingMeter | null = null;
  let ownTrack: LocalTrack | undefined;
  // Whether the person's microphone is to be open, as the interface said last: an opening that takes its time looks here
  let wanted = false;
  // Which microphone and what is done to its sound, as the person chose last
  let capture = DEFAULT_CAPTURE;
  // An opening that is under way, and whether the last one was refused
  let opening: Promise<unknown> | null = null;
  let refused = false;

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
   * Closes the microphone. A track that is on its way to the server is not one the library mutes yet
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
    if (deafened) for (const element of playing.values()) element.muted = true;
  };

  /** What the microphone gives is a new track each time it is opened, and when the library moves to another device by itself. */
  const measureOwn = () => {
    if (!meter || !room || !device) return;
    const own = room.localParticipant;
    const track = own.isMicrophoneEnabled ? own.getTrackPublication(MICROPHONE)?.track : undefined;
    if (track) meter.watch(device.userId, track.mediaStreamTrack);
    else meter.unwatch(device.userId);
    handlers.onMicrophone?.(track?.mediaStreamTrack.label ?? null);
  };

  /** The person's own track, which is one and the same for the whole call; the microphone behind it changes. */
  const ownMicrophone = () => room?.localParticipant.getTrackPublication(MICROPHONE)?.track as LocalAudioTrack | undefined;

  /** Has the library ask for this choice from now on, for a first track and when it opens the one there is again. */
  const aim = (current: Room, choice: CaptureChoice) => {
    current.options.audioCaptureDefaults = constraintsFor(choice);
    const track = ownMicrophone();
    if (track) Object.assign(track.constraints, constraintsFor(choice));
  };

  /** Asks for the microphone that was chosen, and for the browser's default when it is not there. */
  const orDefault = async <T>(choice: CaptureChoice, ask: (choice: CaptureChoice) => Promise<T>): Promise<T> => {
    try {
      return await ask(choice);
    } catch (error) {
      if (!choice.microphone || !isMissing(error)) throw error;
      return ask({ ...choice, microphone: null });
    }
  };

  const openMicrophone = async (current: Room) => {
    wanted = true;
    refused = false;
    const asked = orDefault(capture, async (choice) => {
      aim(current, choice);
      // Closed while the first answer was awaited
      if (wanted) await current.localParticipant.setMicrophoneEnabled(true);
    });
    opening = asked;
    try {
      await asked;
    } catch (error) {
      refused = true;
      throw error;
    } finally {
      if (opening === asked) opening = null;
    }
    // While the browser was asking for the microphone, the person may have closed it, or a key have come that forbids it
    if (!wanted) await current.localParticipant.setMicrophoneEnabled(false);
    measureOwn();
  };

  /**
   * Puts the microphone that was chosen in the place of the open one. The sender stays, and with it what encrypts its frames.
   * The library's own restart lets a new microphone sound for a moment before it looks whether the track is muted, so it is
   * opened here, silent, and given to the track only if the microphone is still to be open.
   */
  const renewMicrophone = async (current: Room) => {
    const choice = capture;
    aim(current, choice);
    const track = ownMicrophone();
    // Refused before: this choice may be one the browser gives
    if (wanted && refused) return openMicrophone(current);
    const stays = () => wanted && !track?.isMuted && room === current && capture === choice;
    if (!track || !stays()) return;
    // The old one first: a browser may give a microphone that is in use only as it is
    track.mediaStreamTrack.stop();
    const stream = await orDefault(choice, (one) => navigator.mediaDevices.getUserMedia({ audio: constraintsFor(one) }));
    const fresh = stream.getAudioTracks()[0];
    fresh.enabled = false;
    try {
      if (stays()) await track.replaceTrack(fresh, false);
    } finally {
      // Closed meanwhile, or a newer choice has come: nothing keeps this one open
      if (!stays() || track.mediaStreamTrack !== fresh) fresh.stop();
    }
    measureOwn();
  };

  const transport: VoiceTransport = {
    async connect(url, token, encryption) {
      // What a caller that is not held to the types may leave out
      if (!encryption?.self || !encryption.key) throw named(UNPROTECTED, "A call is not made without its encryption");
      const own = encryption.self;
      device = own;
      epochKey = encryption.key;
      const kit = await import("livekit-client");
      // Left while the library loaded
      if (closed) throw new Error("The connection was closed before it started");
      // Both are the browser's own lack, and the person is told to use another one
      if (!kit.isBrowserSupported()) throw named(UNSUPPORTED, "This browser cannot make calls");
      if (!kit.isE2EESupported()) throw named(UNSUPPORTED, "This browser cannot make encrypted calls");
      const { VoiceKeyProvider } = await import("./key-provider");
      if (closed) throw new Error("The connection was closed before it started");
      keys = new VoiceKeyProvider(own);
      await keys.setEpoch(epochKey);
      if (closed) throw new Error("The connection was closed before it started");
      // Said before there was a provider to say it to
      if (suspended) await keys.suspend();
      if (closed) throw new Error("The connection was closed before it started");
      cryptor = new Worker(new URL("./e2ee.worker.ts", import.meta.url), { type: "module" });
      meter = createSpeakingMeter((userId, speaking) => handlers.onHeard(userId, speaking));

      const { Room: MediaRoom, RoomEvent, Track } = kit;
      // Rejects when the sound turns out not to be protected while it is being made
      let giveUp: (error: Error) => void = () => {};
      const unprotected = new Promise<never>((_resolve, reject) => (giveUp = reject));
      unprotected.catch(() => {});
      const next = new MediaRoom({
        // Sound only: no video layers to fit to the screen and none to pause
        adaptiveStream: false,
        dynacast: false,
        audioCaptureDefaults: constraintsFor(capture),
        // Muting stops the capture, so the browser's recording mark goes out with it, which is what a muted person expects
        // The sound is sent at one rate through speech and silence, so the size of a packet says nothing: no discontinuous transmission
        // One channel: a stereo input with a microphone on one side of it is not to be heard in one ear
        publishDefaults: { stopMicTrackOnMute: true, dtx: false, forceStereo: false },
        encryption: { keyProvider: keys, worker: cryptor },
      });
      room = next;

      const seen = (participant: Participant) => void keys?.setPeer(participant.identity, participant.metadata).catch(() => {});
      const present = () => {
        if (!closed) handlers.onPresent([...next.remoteParticipants.values()].map((participant) => participant.identity));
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
        // A track the server calls unencrypted is not played here, and the worker drops its frames as well
        if (!publication.isEncrypted) return;
        seen(participant);
        const element = track.attach();
        element.muted = deafened;
        sink.appendChild(element);
        playing.set(track, element);
        meter?.watch(participant.identity, track.mediaStreamTrack);
      });
      next.on(RoomEvent.TrackUnsubscribed, (track, _publication, participant) => {
        track.detach();
        // The element kept here and not what detach() answers: the library may have let go of it already
        playing.get(track)?.remove();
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
      next.on(RoomEvent.Reconnected, () => handlers.onReconnected?.());
      // The library may have gone to another microphone by itself; the one that was chosen is taken again when it is there
      next.on(RoomEvent.MediaDevicesChanged, async () => {
        const chosen = capture.microphone?.id;
        if (!chosen) return;
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        if (room !== next || !devices.some((one) => one.kind === "audioinput" && one.deviceId === chosen)) return;
        if (ownMicrophone()?.mediaStreamTrack.getSettings().deviceId !== chosen) await transport.setCapture(capture).catch(() => {});
      });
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
        handlers.onKeyNeeded();
      });
      // Before connect, so nothing is published or asked for in the clear
      await next.setE2EEEnabled(true);
      if (closed) throw new Error("The connection was closed before it started");

      await Promise.race([next.connect(url, token), unprotected]);
      if (closed) throw new Error("The connection was closed before it started");
      // The name in the token is what the library encrypts under, and the server gave it
      if (next.localParticipant.identity !== own.userId) throw named(UNPROTECTED, "The server gave this connection another name");
      connected = true;
      // The people who were in the room already are not announced
      next.remoteParticipants.forEach(seen);
      present();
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
      if (!device) throw new Error("There is no connection to give a key to");
      // An answer that was overtaken by a newer one
      if (epochKey && key.groupId === epochKey.groupId && key.epoch < epochKey.epoch) return;
      epochKey = key;
      suspended = false;
      // The microphone first: a device that may not send does not wait for the keys to be installed
      const allowed = maySend(key, device);
      // Read before it is closed: a microphone that is closed, or about to be, opens on this epoch and not on the one before
      const sending = allowed && !!room?.localParticipant.isMicrophoneEnabled;
      const closing = allowed ? undefined : close();
      await Promise.all([closing, keys?.setEpoch(key, { now: !sending })]);
      measureOwn();
    },

    async suspend() {
      suspended = true;
      await Promise.all([close(), keys?.suspend()]);
      measureOwn();
    },

    async setMicrophone(open) {
      const current = room;
      if (!current) return;
      if (!open) {
        await close();
        measureOwn();
        return;
      }
      if (suspended || !device || !epochKey || !maySend(epochKey, device)) throw new Error("This device may not send in this room now");
      await openMicrophone(current);
    },

    async setCapture(choice) {
      capture = choice;
      const current = room;
      if (!current) return;
      // One that is being opened was asked for with the choice before
      await opening?.catch(() => {});
      if (capture !== choice || room !== current) return;
      await renewMicrophone(current).catch((error) => {
        handlers.onMicrophone?.(null);
        throw error;
      });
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
