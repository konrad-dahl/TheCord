import type { Room } from "livekit-client";
import type { VoiceDrop, VoiceTransport, VoiceTransportFactory } from "./transport";

/**
 * The one place the media client (livekit-client) is bound to the interface in transport.ts. The library is loaded by
 * connect(), when someone joins a room, so no page carries it until then (and a server render never touches it).
 *
 * Nothing here polls: the library tells what happens (a track arrives, someone speaks, the connection ends), and this
 * file passes it on. What it keeps is the audio elements the others' sound plays through, which it adds when a track
 * arrives and removes when it goes.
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

export const createLiveKitTransport: VoiceTransportFactory = (handlers) => {
  let room: Room | null = null;
  let closed = false;
  // Set when connect has succeeded: before it, a failure is the rejection of connect and nothing else
  let connected = false;
  let deafened = false;
  // The page's own element for the sound, so it is removed with the connection and never left in the page
  let sink: HTMLElement | null = null;
  const playing = new Map<object, HTMLMediaElement>();

  const removeElements = () => {
    for (const element of playing.values()) element.remove();
    playing.clear();
    sink?.remove();
    sink = null;
  };

  const transport: VoiceTransport = {
    async connect(url, token) {
      const kit = await import("livekit-client");
      // Left while the library loaded
      if (closed) throw new Error("The connection was closed before it started");
      if (!kit.isBrowserSupported()) throw new Error("This browser cannot make calls");

      const { Room: MediaRoom, RoomEvent, ParticipantEvent, Track } = kit;
      const next = new MediaRoom({
        // Sound only: no video layers to fit to the screen and none to pause
        adaptiveStream: false,
        dynacast: false,
        audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        // Muting stops the capture, so the browser's recording mark goes out with it, which is what a muted person expects
        publishDefaults: { stopMicTrackOnMute: true, dtx: true },
      });
      room = next;

      sink = document.createElement("div");
      sink.hidden = true;
      sink.setAttribute("data-voice-sound", "");
      document.body.appendChild(sink);

      next.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind !== Track.Kind.Audio || !sink) return;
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
        next.removeAllListeners();
        handlers.onDisconnected(dropReason(kit, reason));
      });
      next.localParticipant.on(ParticipantEvent.IsSpeakingChanged, (speaking) => handlers.onSpeaking(speaking));

      await next.connect(url, token);
      if (closed) throw new Error("The connection was closed before it started");
      connected = true;
      // The tap that joined may still count for the browser, and then the sound starts here; when it does not, the
      // interface is told to ask for a tap. Not waited for: the person is in the room either way.
      void next
        .startAudio()
        .catch(() => {})
        .then(() => {
          if (!closed) handlers.onAudioBlocked?.(!next.canPlaybackAudio);
        });
    },

    async setMicrophone(open) {
      const current = room;
      if (!current) return;
      await current.localParticipant.setMicrophoneEnabled(open);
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
      if (!current) return;
      // The handlers hear nothing of an end the person asked for
      current.removeAllListeners();
      current.localParticipant.removeAllListeners();
      await current.disconnect();
    },
  };
  return transport;
};
