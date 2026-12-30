/**
 * Who may be in a server's group, as one device knows it. The server says who is a member; it does not decide who can read. A
 * device keeps, for each server, the people it knows to have been let in and the identity key each was let in with, in its sealed
 * state (`Meta.known` in engine.ts), and holds the server's word against it:
 *
 *  - A person enters only on a decision: an owner or a moderator pressed approve for exactly that identity key, on this device, or
 *    on another one that said so in an `admit` message of the group (dm-protocol.ts), signed with that person's identity.
 *  - Somebody who is in enters with further devices on the word of their own signed device list.
 *  - Whoever has no device left in the group needs a new decision to come back, whoever took the last one out. A person who restored
 *    their identity on a new device and gave up the old one is no exception: their own signed list cannot tell that from somebody who
 *    was removed and took the device off it first, and a server can keep any other word of the removal from a device.
 *  - A decision that was not carried out goes with a commit that changes nobody: an owner's or a moderator's device makes one when it
 *    removes somebody who has no device in the group, since the server cannot let the group go on without it.
 *  - In a group that takes the place of one this device knew (a restart, or a welcome after a removal), nothing is sent while it
 *    holds somebody the device does not know. The server can make up such a group; it cannot make up the people.
 *
 * What it rests on: the first time a device sees a server's group it takes the people in it as they are (`told`). Who is an owner or
 * a moderator is the server's word, so a person who is in the group can be made one by a server that works with them.
 */
export interface Known {
  /** The identity key the person was let in with (base64url). */
  key: string;
  /**
   *  - "in": let in, and seen in the group;
   *  - "told": in the group when this device first saw it, or accepted here by the person who uses the device: whose device a leaf
   *    is was the server's word, so a further device of theirs waits for a decision or for another member's word;
   *  - "approved": decided, and not in the group yet.
   */
  how: "in" | "told" | "approved";
  /** Who decided, for one who is approved. */
  by?: string;
  /** When, by the clock of whoever decided and never later than this device's own. */
  at?: number;
  /** For one who is approved: the server has called them a member since. When it no longer does, the decision is void. */
  listed?: boolean;
}
export type KnownPeople = Record<string, Known>;

/** A decision that nobody carried out in this time has lapsed: the person is asked about again. */
export const APPROVAL_DAYS = 7;

export interface EntryFacts {
  me: string;
  now: number;
  /** The owners and moderators in the group now, as the server lists them. */
  admins: readonly string[];
  /** The identity key a person is in the group with, as this device's own tree has it. */
  seated(userId: string): string | undefined;
}

/** Whether devices of a person with this identity key may be added to the group. */
export function mayEnter(known: Known | undefined, key: string, facts: EntryFacts): boolean {
  if (!known || known.key !== key) return false;
  if (known.how !== "approved") return known.how === "in";
  if (facts.now - (known.at ?? 0) > APPROVAL_DAYS * 86_400_000) return false;
  // A decision counts for as long as whoever made it is an owner or a moderator, and still in the group
  return known.by === facts.me || (!!known.by && facts.admins.includes(known.by) && facts.seated(known.by) !== undefined);
}

/** Takes a decision into what is known of a person. `seat` is the key they are in the group with, if they are. */
export function decide(known: Known | undefined, decision: { key: string; by: string; at: number }, seat: string | undefined): Known {
  if (seat === decision.key || (known?.how === "in" && known.key === decision.key)) return { key: decision.key, how: "in" };
  return { ...decision, how: "approved" };
}

/**
 * Whether a decision stands in the epoch it arrived in. It names the epoch it was made in and is signed with it, so a member who
 * sends an old one again changes nothing: a removal began a later epoch, and so did this device's own time in the group.
 */
export const stillStands = (made: number, arrived: number, group: { joinedEpoch: number; removalEpoch?: number; clearedEpoch?: number }): boolean =>
  made <= arrived && made >= Math.max(group.joinedEpoch, group.removalEpoch ?? 0, group.clearedEpoch ?? 0);
