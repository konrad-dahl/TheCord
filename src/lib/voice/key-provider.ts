import { BaseKeyProvider, createKeyMaterialFromBuffer } from "livekit-client";
import type { VoiceDevice, VoiceEpochKey } from "./types";

/**
 * The keys of one encrypted voice connection. Every sender has a key of their own for every epoch of the server's group,
 * derived here from the epoch's key and handed to the media client, whose worker encrypts and decrypts the frames with
 * what it derives from it. It imports the media client, so only livekit-transport.ts imports it, and only when a room is
 * joined.
 *
 * The worker keeps a ring of keys per person and reads the place in it from each frame. An epoch's keys go in the place
 * `epoch % 16`. Nothing can take a key out of the ring, and a removed device still holds the old ones, so a place that is
 * done with is written over with a key nobody has.
 */

const SENDER_SALT = "thecord-voice-sender-v1";
const RING = 16;
/** How long the others get to install a new epoch before this device sends with it, when nobody left the group with it. */
export const SWITCH_AFTER_MS = 1_000;
/** How long the frames of the epoch before are still heard. */
export const RETIRE_AFTER_MS = 2_000;

/**
 * One device's key material for one epoch: HKDF-SHA256 over the epoch's key, with the salt above and the info
 * `userId || 0 || deviceId`, 32 bytes. The media client derives its AES key from this.
 */
export async function deriveSenderKey(epochKey: CryptoKey, { userId, deviceId }: VoiceDevice): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const bytes = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode(SENDER_SALT), info: encoder.encode(`${userId}\u0000${deviceId}`) },
    epochKey,
    256,
  );
  try {
    return await createKeyMaterialFromBuffer(bytes);
  } finally {
    new Uint8Array(bytes).fill(0);
  }
}

/** A key that nobody else has, to write over one that somebody does. */
function unknownKey(): Promise<CryptoKey> {
  return createKeyMaterialFromBuffer(crypto.getRandomValues(new Uint8Array(32)).buffer);
}

export class VoiceKeyProvider extends BaseKeyProvider {
  private current: VoiceEpochKey | null = null;
  /** The device each other person in the room says they are on (their token's metadata). */
  private readonly peers = new Map<string, string>();
  /** For each place in the ring, the others who have a key of somebody's there, and not one of nobody's. */
  private readonly holders = Array.from({ length: RING }, () => new Set<string>());
  private readonly retiring = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly switching = new Set<ReturnType<typeof setTimeout>>();
  /** The place this device sends with. */
  private ownIndex = 0;
  /** The epoch this device's own key was last made for. Null while it holds none, or one that nobody has. */
  private ownEpoch: Pick<VoiceEpochKey, "groupId" | "epoch"> | null = null;
  private disposed = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly self: VoiceDevice) {
    // A key for each sender, never ratcheted by the library, and never given up on after frames that did not open
    super({ sharedKey: false, ratchetWindowSize: 0, failureTolerance: -1, keyringSize: RING });
  }

  /**
   * The group is in this epoch. An older epoch of the same group than the one held is ignored.
   *
   * A key that is blocked, or that does not list this device, leaves it nothing to send with: its own key is written over with
   * one nobody has, so a microphone that opens all the same is heard by nobody. A good key is sent with after SWITCH_AFTER_MS,
   * and at once when waiting would mean to send with a key that somebody who is out still holds: a device left the group with
   * this epoch (one that was lingering among them), or there was no good key before. `now` asks for the same, for a microphone that is closed.
   */
  setEpoch(next: VoiceEpochKey, { now = false }: { now?: boolean } = {}): Promise<void> {
    return this.inTurn(async () => {
      const before = this.current;
      const sameGroup = before?.groupId === next.groupId;
      if (before && sameGroup && next.epoch < before.epoch) return;
      const index = next.epoch % RING;

      const theirs = new Map<string, CryptoKey>();
      for (const [userId, deviceId] of this.peers) {
        if (certified(next, userId, deviceId)) theirs.set(userId, await deriveSenderKey(next.key, { userId, deviceId }));
      }
      const maySend = !next.blocked && certified(next, this.self.userId, this.self.deviceId);
      // Not "the epoch is new": this device can be listed, or the block lifted, later in the same one
      const held = this.ownEpoch?.groupId === next.groupId && this.ownEpoch.epoch === next.epoch;
      const mine = maySend && !held ? await deriveSenderKey(next.key, this.self) : null;
      const nobodys = maySend ? null : [await unknownKey(), await unknownKey()];
      const nothingGoodBefore = !this.ownEpoch;
      const somebodyLeft = !!before && (!!before.lingering || before.devices.some((device) => !certified(next, device.userId, device.deviceId)));
      const unused = new Map<string, CryptoKey>();
      for (const userId of this.holders[index]) if (!theirs.has(userId)) unused.set(userId, await unknownKey());
      if (this.disposed) return;

      this.current = next;
      clearTimeout(this.retiring.get(index));
      this.retiring.delete(index);
      // Whatever is left in this place from before (sixteen epochs ago, or a group before a restart) goes at once
      for (const [userId, key] of unused) {
        this.onSetEncryptionKey(key, userId, index);
        this.holders[index].delete(userId);
      }
      for (const [userId, key] of theirs) this.hear(userId, key, index);
      if (before && before.epoch % RING !== index) this.retireLater(before.epoch % RING);
      if (nobodys) this.silence(nobodys, index);
      else if (mine) {
        this.ownEpoch = { groupId: next.groupId, epoch: next.epoch };
        this.sendWith(mine, index, now || nothingGoodBefore || somebodyLeft);
      }
    });
  }

  /** No key is good until the next one: this device has nothing to send with. */
  suspend(): Promise<void> {
    return this.inTurn(async () => {
      const nobodys = [await unknownKey(), await unknownKey()];
      if (!this.disposed) this.silence(nobodys, this.ownIndex);
    });
  }

  /** Another person in the room is on this device. A device that is not in the group gets no key and is not heard. */
  setPeer(userId: string, deviceId: string | undefined): Promise<void> {
    return this.inTurn(async () => {
      // The media server names the people; one it gives this device's own name is not to touch its key
      if (userId === this.self.userId) return;
      if (deviceId) this.peers.set(userId, deviceId);
      else this.peers.delete(userId);
      const epoch = this.current;
      if (!epoch) return;
      const index = epoch.epoch % RING;
      if (deviceId && certified(epoch, userId, deviceId)) {
        const key = await deriveSenderKey(epoch.key, { userId, deviceId });
        if (!this.disposed) this.hear(userId, key, index);
      } else if (this.holders[index].has(userId)) {
        const key = await unknownKey();
        if (this.disposed) return;
        this.onSetEncryptionKey(key, userId, index);
        this.holders[index].delete(userId);
      }
    });
  }

  /** The person left the room: the epochs to come make no key for them. */
  removePeer(userId: string): void {
    void this.inTurn(async () => {
      this.peers.delete(userId);
    });
  }

  /**
   * The media client asks this after a reconnect, to know which key this device sends with. The library's own answer is
   * the place of the key set last, which is often somebody else's.
   */
  override getLatestManuallySetKeyIndex(): number {
    return this.ownIndex;
  }

  /** Resolves when everything asked for so far is installed. */
  settled(): Promise<void> {
    return this.inTurn(async () => {});
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of [...this.retiring.values(), ...this.switching]) clearTimeout(timer);
    this.retiring.clear();
    this.switching.clear();
    this.peers.clear();
    this.current = null;
  }

  /** One change at a time, so ten epochs in a row install in their order. */
  private inTurn(change: () => Promise<void>): Promise<void> {
    const done = this.queue.then(change);
    this.queue = done.catch(() => {});
    return done;
  }

  private hear(userId: string, key: CryptoKey, index: number): void {
    this.onSetEncryptionKey(key, userId, index);
    this.holders[index].add(userId);
  }

  private retireLater(index: number): void {
    clearTimeout(this.retiring.get(index));
    this.retiring.set(
      index,
      setTimeout(() => {
        this.retiring.delete(index);
        void this.inTurn(async () => {
          // The place may have been taken by a newer epoch while this waited its turn
          if (!this.current || this.current.epoch % RING === index) return;
          for (const userId of this.holders[index]) {
            const key = await unknownKey();
            if (this.disposed) return;
            this.onSetEncryptionKey(key, userId, index);
            this.holders[index].delete(userId);
          }
        });
      }, RETIRE_AFTER_MS),
    );
  }

  /** Writes over this device's own key where it sends with it, and at `index`, which it sends with from here on. */
  private silence([one, other]: CryptoKey[], index: number): void {
    const before = this.ownIndex;
    this.stopSwitching();
    this.ownEpoch = null;
    this.ownIndex = index;
    if (before !== index) this.onSetEncryptionKey(one, this.self.userId, before);
    this.onSetEncryptionKey(other, this.self.userId, index);
  }

  private stopSwitching(): void {
    for (const timer of this.switching) clearTimeout(timer);
    this.switching.clear();
  }

  /** After the others have the key, or at once: then a switch that still waits is of an earlier epoch and is not made. */
  private sendWith(key: CryptoKey, index: number, now: boolean): void {
    const install = () => {
      this.ownIndex = index;
      this.onSetEncryptionKey(key, this.self.userId, index);
    };
    if (now) {
      this.stopSwitching();
      install();
      return;
    }
    const timer = setTimeout(() => {
      this.switching.delete(timer);
      install();
    }, SWITCH_AFTER_MS);
    this.switching.add(timer);
  }
}

function certified(epoch: VoiceEpochKey, userId: string, deviceId: string): boolean {
  return epoch.devices.some((device) => device.userId === userId && device.deviceId === deviceId);
}
