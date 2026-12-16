// The binding in livekit-transport.ts is tested against a stand-in for the media client (voice-livekit-transport.test.ts).
// This file holds the stand-in to the real library: every name the binding uses is there, the options it builds a room with
// are accepted, and the library's reasons for a disconnect read the way dropReason expects. A library that is raised and
// renames one of them fails here, and not in a browser.
import { describe, expect, it } from "vitest";
import * as kit from "livekit-client";
import { dropReason } from "@/lib/voice/livekit-transport";

describe("the real media client the binding is made for", () => {
  it("has the events, the track kind and the checks the binding uses", () => {
    expect(kit.RoomEvent.TrackSubscribed).toBeTypeOf("string");
    expect(kit.RoomEvent.TrackUnsubscribed).toBeTypeOf("string");
    expect(kit.RoomEvent.AudioPlaybackStatusChanged).toBeTypeOf("string");
    expect(kit.RoomEvent.Disconnected).toBeTypeOf("string");
    expect(kit.ParticipantEvent.IsSpeakingChanged).toBeTypeOf("string");
    expect(kit.Track.Kind.Audio).toBe("audio");
    expect(kit.isBrowserSupported).toBeTypeOf("function");
  });

  it("makes a room of the options the binding gives it, with what the binding calls on it", () => {
    const room = new kit.Room({
      adaptiveStream: false,
      dynacast: false,
      audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      publishDefaults: { stopMicTrackOnMute: true, dtx: true },
    });
    expect(room.connect).toBeTypeOf("function");
    expect(room.disconnect).toBeTypeOf("function");
    expect(room.startAudio).toBeTypeOf("function");
    expect(room.canPlaybackAudio).toBeTypeOf("boolean");
    expect(room.removeAllListeners).toBeTypeOf("function");
    expect(room.localParticipant.setMicrophoneEnabled).toBeTypeOf("function");
    expect(room.localParticipant.removeAllListeners).toBeTypeOf("function");
    // The room is held to the options it was given
    expect(room.options.adaptiveStream).toBe(false);
    expect(room.options.dynacast).toBe(false);
    expect(room.options.publishDefaults.stopMicTrackOnMute).toBe(true);
    expect(room.options.audioCaptureDefaults).toMatchObject({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  });

  it("gives a person who is not connected no sound to play and nothing to leave", async () => {
    const room = new kit.Room();
    await expect(room.disconnect()).resolves.toBeUndefined();
  });

  it("names its reasons the way dropReason reads them", () => {
    expect(dropReason(kit, kit.DisconnectReason.DUPLICATE_IDENTITY)).toBe("replaced");
    expect(dropReason(kit, kit.DisconnectReason.PARTICIPANT_REMOVED)).toBe("removed");
    expect(dropReason(kit, kit.DisconnectReason.ROOM_DELETED)).toBe("removed");
    expect(dropReason(kit, kit.DisconnectReason.CLIENT_INITIATED)).toBe("dropped");
    expect(dropReason(kit, kit.DisconnectReason.JOIN_FAILURE)).toBe("dropped");
  });
});
