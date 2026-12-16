import { createLiveKitTransport } from "./livekit-transport";

/**
 * The browser's side of a voice connection, as the interface sees it: connect to a room with a token, open and close the
 * microphone, stop hearing the others, and say when the person's own speaking starts and stops. The interface is built
 * on this and not on a media library, so what the connection does is tested without a media server (and without a
 * microphone), and the one file that binds the library lives in one place (livekit-transport.ts).
 */

/** Why a connection ended without the person leaving: the network or the server dropped it, the same person connected from another window, or the server removed them (a move, a kick, a closed room). */
export type VoiceDrop = "dropped" | "replaced" | "removed";

export interface VoiceTransportHandlers {
  /** The person's own speaking changed, as the media client measures it from their microphone. */
  onSpeaking(speaking: boolean): void;
  /** The connection ended and the person did not ask for it. */
  onDisconnected(reason: VoiceDrop): void;
  /**
   * The browser will not play the others' sound until the person taps (a phone's autoplay rule), or now will. Not every
   * transport has the rule, so it is optional.
   */
  onAudioBlocked?(blocked: boolean): void;
}

export interface VoiceTransport {
  /** Connect to the room the token is for. Rejects when the media server cannot be reached or refuses the token. */
  connect(url: string, token: string): Promise<void>;
  /** Open or close the microphone. Opening asks the browser for it, which may be refused. */
  setMicrophone(open: boolean): Promise<void>;
  /** Stop playing everyone else's sound (deafened) or play it again. */
  setDeafened(deafened: boolean): void;
  /** Start the sound after onAudioBlocked said it cannot start by itself. It has to be called from the person's tap. */
  startAudio?(): Promise<void>;
  /** End the connection. The handlers hear nothing of it. */
  disconnect(): Promise<void>;
}

export type VoiceTransportFactory = (handlers: VoiceTransportHandlers) => VoiceTransport;

/**
 * The factory that makes a transport on the media client (livekit-client) in the browser. The library is loaded when the
 * first room is joined, so a page that never joins one does not carry it. It stays typed as possibly null: a build
 * without a media client would put null here, and with null a voice channel shows who is in it and joining says that
 * calls are not enabled.
 */
export const createVoiceTransport: VoiceTransportFactory | null = createLiveKitTransport;
