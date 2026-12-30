/**
 * The shapes the encrypted-voice code shares: the engine makes a key for a voice room, the media binding installs it,
 * and the interface carries it from one to the other. Types only, so anything may import this file.
 */

/** One device of a person that is a certified leaf of this device's own copy of the group's tree. */
export interface VoiceDevice {
  userId: string;
  deviceId: string;
}

/**
 * Why the microphone has to stay closed: somebody is owed a removal that could not be committed, or the tree holds a
 * device nothing certifies. Either way somebody who should not hear the room might.
 */
export type VoiceBlocked = "owed_removal" | "uncertified_device";

/** What one voice room needs for one epoch of the server's group. */
export interface VoiceEpochKey {
  groupId: string;
  epoch: number;
  /** The room's key material for this epoch: an HKDF key, not extractable, usable for `deriveBits`. */
  key: CryptoKey;
  /** The devices that may be heard. A key is made for these and for nobody else. */
  devices: VoiceDevice[];
  /** Set when this device must not send. */
  blocked?: VoiceBlocked;
}
