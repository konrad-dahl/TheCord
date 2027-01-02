import type { CaptureChoice } from "./capture";
import { createLiveKitTransport } from "./livekit-transport";
import type { VoiceDevice, VoiceEpochKey } from "./types";

/**
 * The browser's side of a voice connection, as the interface sees it: connect to a room with a token and the keys of the call,
 * open and close the microphone, stop hearing the others, and say who is speaking. The interface is built
 * on this and not on a media library, so what the connection does is tested without a media server (and without a
 * microphone), and the one file that binds the library lives in one place (livekit-transport.ts).
 *
 * Every connection is end-to-end encrypted. There is no way to ask for another kind.
 */

/**
 * Why a connection ended without the person leaving: the network or the server dropped it, the same person connected from
 * another window, the server removed them (a move, a kick, a closed room), or the sound of the call could no longer be
 * protected and the transport ended it itself.
 */
export type VoiceDrop = "dropped" | "replaced" | "removed" | "unprotected";

/** What makes a connection end-to-end encrypted. */
export interface VoiceEncryption {
  /** This device. The token has to be for its userId. */
  self: VoiceDevice;
  /** The key of the epoch the server's group is in now. */
  key: VoiceEpochKey;
}

export interface VoiceTransportHandlers {
  /**
   * Somebody in the room, this person included, started or stopped speaking, as this device measures it from the sound (levels.ts).
   * It is for this screen and is told to nobody.
   */
  onHeard(userId: string, speaking: boolean): void;
  /** The connection ended and the person did not ask for it. */
  onDisconnected(reason: VoiceDrop): void;
  /** The connection had been gone and the media client mended it by itself. */
  onReconnected?(): void;
  /**
   * Everyone else who is connected to the room now, by the media server's word. The list of the call is the app's, and
   * somebody here who is not on it is listening without being shown.
   */
  onPresent(userIds: string[]): void;
  /**
   * The browser will not play the others' sound until the person taps (a phone's autoplay rule), or now will. Not every
   * transport has the rule, so it is optional.
   */
  onAudioBlocked?(blocked: boolean): void;
  /** The name of the microphone that is open, as the browser gives it, each time one is opened; null when it is closed. */
  onMicrophone?(label: string | null): void;
  /** Sound arrived that no key opens: the group may have moved on. Not for every frame. */
  onKeyNeeded(): void;
}

export interface VoiceTransport {
  /**
   * Connect to the room the token is for. Rejects when the media server cannot be reached or refuses the token,
   * in a browser that cannot make calls or cannot encrypt their sound (an error named `EncryptionUnsupportedError`) and
   * when the sound would not be protected, for one because the server gave this connection another name than this person's
   * (`UnprotectedCallError`). It never goes on without encryption, and rejects when it is given none.
   */
  connect(url: string, token: string, encryption: VoiceEncryption): Promise<void>;
  /**
   * The group moved on, or what this device may do in it changed. A key that is blocked, or that does not list this
   * device, closes the microphone, and it stays closed until setMicrophone opens it. From the moment connect was
   * called.
   */
  rekey(key: VoiceEpochKey): Promise<void>;
  /**
   * The key held may be of an epoch the group has left, and no other can be had: closes the microphone and leaves this device
   * nothing to send with until the next rekey. From the moment connect was called.
   */
  suspend(): Promise<void>;
  /**
   * Open or close the microphone. Opening asks the browser for it, which may be refused, and is refused here while the
   * key says this device may not send, or there is none.
   */
  setMicrophone(open: boolean): Promise<void>;
  /**
   * Which microphone to use and how. An open one is changed at once; a closed one stays closed and is opened with it. Also before
   * connect. Rejects when the browser does not give the microphone, and then none is open.
   */
  setCapture(choice: CaptureChoice): Promise<void>;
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
