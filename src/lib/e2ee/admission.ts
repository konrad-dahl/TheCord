/**
 * Who may be added to the encrypted group of a server, decided by a member's own device. The server says who is a member; a device
 * that added whomever it named would let the server read what is written after, with an account of its own making. So:
 *
 *  - A person is known by their identity key, never by the server's name for them. A new identity is a new decision.
 *  - A person enters only on a decision: an owner or a moderator pressed approve for exactly that identity key, on this device, or
 *    on another one that said so in an `admit` message of the group (dm-protocol.ts), signed with that person's identity.
 *  - Everything here is kept by group. A decision for one group is none for another, not for the one that takes its place either.
 *  - A decision is looked at again at every try to make the commit that carries it out: the group may have moved on in between.
 *  - Somebody who is in enters with further devices on the word of their own signed device list, for as long as this device's own tree
 *    has them in the group with the same identity key. Whoever has no device left in it needs a new decision, whoever took the last
 *    one out. A person's list can name somebody else's device, so what keeps them in is a device that this one added for them, or that
 *    somebody it can account for has said is theirs.
 *  - What a device remembers from another group, or from before it was welcomed again, adds nobody. It can suggest people on the
 *    screen, and hold back what this device sends.
 *  - A signed word counts as far as this device can account for who signed it: a person who was in the group before it, on the
 *    server's word, lets nobody in here.
 *  - Nobody is added while no member has signed for which server the group is of (`GroupMeta.named` in engine.ts).
 *  - A decision that was not carried out goes with a commit that changes nobody: an owner's or a moderator's device makes one when it
 *    removes somebody who has no device in the group, since the server cannot let the group go on without it.
 *  - In a group that takes the place of one this device knew (a restart, or a welcome after a removal), nothing is sent and nobody is
 *    added while it holds somebody the device does not know. The server can make up such a group; it cannot make up the people. That the
 *    device knows a server, if only that it was alone in it, is its own memory, which no answer of the server's takes away.
 *  - A signed word counts in the group it was said in, which is told by a value only its devices can work out, and not by its id.
 *
 * What a decision rests on is in docs/security/design.md, "Who is let into a server's group".
 */

/** How this device comes to know a person in a group. */
export interface Known {
  key: string;
  /**
   *  - "approved": an owner or a moderator let them in, and no device of theirs is in the group yet;
   *  - "in": they came in on a decision, or were in when this device began to keep this. Their further devices follow them;
   *  - "told": they were there when this device came, or somebody it knows only that way named them. They are written in front of,
   *    and nobody is added on it, a device of their own included.
   */
  how: "approved" | "in" | "told";
  /**
   * For one who is told of: the owners and moderators who let them in, by words this device could not account for. When its person lets
   * one of these in here, theirs count (`saidBy`).
   */
  said?: Record<string, { key: string; at: number; devices: string[] }>;
  /** For one who is approved: who decided, and the identity key they decided with. */
  by?: string;
  byKey?: string;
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
  /**
   * The identity key a person is in the group with, as this device's own tree has it, on a device that is surely theirs. None for one who
   * has replaced that identity since.
   */
  seated(userId: string): string | undefined;
}

/** Whether devices of a person with this identity key may be added to the group. */
export function mayEnter(userId: string, known: Known | undefined, key: string, facts: EntryFacts): boolean {
  if (!known || known.key !== key) return false;
  if (known.how === "told") return false;
  if (known.how === "in") return facts.seated(userId) === key;
  if (facts.now - (known.at ?? 0) > APPROVAL_DAYS * 86_400_000) return false;
  // A decision counts for as long as whoever made it is an owner or a moderator, and in the group with the identity they signed with. This
  // person's own identity is the one their device holds now
  return !!known.by && !!known.byKey && (known.by === facts.me || facts.admins.includes(known.by)) && facts.seated(known.by) === known.byKey;
}

/**
 * Takes in a decision of somebody this device can account for. `seat` is the key the person is in the group with, if they are, on a
 * device that is theirs by more than their own list (`stands` in engine.ts).
 */
export function decide(decision: { key: string; by: string; byKey: string; at: number }, seat: string | undefined): Known {
  return seat === decision.key ? { key: decision.key, how: "in" } : { ...decision, how: "approved" };
}

/**
 * This person has let `by` in, who was only told of before: what `by` had decided with that same identity key, to be taken in as if it
 * had been heard now. A decision that a removal or its age has ended is not among them, or is too old to be carried out (`mayEnter`).
 */
export function saidBy(people: KnownPeople, by: string, byKey: string): [string, { key: string; at: number; devices: string[] }][] {
  return Object.entries(people).flatMap(([userId, known]) => {
    const word = known.how === "told" ? known.said?.[by] : undefined;
    return word?.key === byKey ? [[userId, { key: known.key, at: word.at, devices: word.devices }] as [string, { key: string; at: number; devices: string[] }]] : [];
  });
}

/**
 * Whether a decision stands in the epoch it arrived in. It names the epoch it was made in and is signed with it, so a member who
 * sends an old one again changes nothing: a removal began a later epoch, and so did this device's own time in the group.
 */
export const stillStands = (made: number, arrived: number, group: { joinedEpoch: number; removalEpoch?: number; clearedEpoch?: number }): boolean =>
  made <= arrived && made >= Math.max(group.joinedEpoch, group.removalEpoch ?? 0, group.clearedEpoch ?? 0);
