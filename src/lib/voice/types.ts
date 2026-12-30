/**
 * The shapes the encrypted-voice code shares: the engine makes a key for a voice room, the media binding installs it,
 * and the interface carries it from one to the other (key-follower.ts). Types only, so anything may import this file.
 */

/** One device of a person that is a certified leaf of this device's own copy of the group's tree. */
export interface VoiceDevice {
  userId: string;
  deviceId: string;
}

/**
 * Why the microphone has to stay closed: somebody is owed a removal that could not be committed, the tree holds a device
 * nothing certifies, or the group took the place of the one this device knew and holds somebody it does not know. In each
 * case somebody who should not hear the room might.
 */
export type VoiceBlocked = "owed_removal" | "uncertified_device" | "unknown_person";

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
  /** With `uncertified_device`: the people the server says those devices are of. Empty when it names nobody. */
  unvouched?: string[];
  /**
   * A revoked device or one of a deleted account is still in the tree, which only an owner's or a moderator's device can change.
   * The call goes on: a member could otherwise close everybody's microphone by revoking a device of their own.
   */
  lingering?: true;
}

/** Why a person's microphone is closed though nothing they or a moderator did closed it. */
export type VoiceHold =
  | VoiceBlocked
  /** This device could not get the call's key for the epoch the group may be in, so it does not know who can hear. */
  | "no_key";

/** Something happened that may have changed the key of a call. */
export type VoiceKeySignal =
  /** The group is in this epoch, or was a moment ago. */
  | { type: "epoch"; groupId: string; epoch: number }
  /** Somebody is owed a removal, who holds the key in use. */
  | { type: "removal" }
  /** Anything else: the stream was away, the group was started again, a device came or went. */
  | { type: "changed" };

/** Why this device cannot join an encrypted call: it holds no identity yet, it is not in the server's group, or it has no key. */
export type VoiceRefusal = "needsDevice" | "notInGroup" | "noKey";

/** Where a page gets the keys of its calls: the person's device, behind EncryptedServerWorkspace. */
export interface VoiceKeySource {
  /** This device, once it is in the server's group, or why it is not. Waits while the page is still finding out. */
  enter(): Promise<{ self: VoiceDevice } | { refused: VoiceRefusal }>;
  /** The key of the room for the epoch the group is in now. Rejects when it cannot be had. */
  key(channelId: string): Promise<VoiceEpochKey>;
  subscribe(listener: (signal: VoiceKeySignal) => void): () => void;
}
