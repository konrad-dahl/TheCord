/**
 * Who may change a group. The server cannot read a commit: it holds its rules against what the sender said the commit does
 * (`adds`, `removes`), so a device holds them against what the commit really does before it applies it. The module reads the
 * commit without applying it (`process` in wasm/src/lib.rs) and says which leaf made it and which leaves it adds and removes;
 * it refuses by itself a commit that does anything else, or that renames the leaf of the device that made it.
 *
 *  - A commit that only renews its maker's keys is anyone's to make.
 *  - A device is added only if it is the one its person's signed key log names, and only by another device of that person or,
 *    in a group of a server, by an owner or a moderator. In the newest commit the server has to list it as added there too,
 *    or its person's log has to show it revoked. (A device that was added and whose account went before anybody read the
 *    commit cannot be told from a hidden one: it is refused until a device that did take the commit in has removed it.)
 *  - A device is removed only if the server has let it go: it took the removal under its own rules (the person's own device, an
 *    owner or a moderator, or somebody who no longer qualifies), or the device was revoked. One it still lists as it did before
 *    is a removal it was never told of.
 *
 * Who is an owner or a moderator, and what the server lists, is the server's word. A commit is often read long after it was
 * made, by when roles and people have changed, and a refusal stops a device where it is. So the owners and moderators this
 * device last saw count beside the present ones, and once the group has gone on two more things stand:
 *  - an addition the server still lists as made by that very commit: it took it under its own rules;
 *  - in a group of a server, an unlisted addition by somebody who has left: nothing is left to ask about them, and the leaf is
 *    owed a removal, which an owner's or a moderator's device makes; a device that never looked at the leaf sends nothing to the
 *    group until then (`settleRemovals` in engine.ts).
 */
import type { GroupState } from "./api";
import { readFrames, text, toB64u } from "./bytes";

/** A leaf of a group's tree: the device its credential names and the key it signs with (base64url). */
export interface Leaf {
  deviceId: string;
  key: string;
}

/** What a commit does, as the module read it. */
export interface Change {
  by: Leaf;
  added: Leaf[];
  removed: Leaf[];
}

/** What `process` answers for a commit, after the kind byte. */
export function readChange(bytes: Uint8Array): Change {
  const [by, added, removed] = readFrames(bytes).map((list) => {
    const parts = readFrames(list);
    const leaves: Leaf[] = [];
    for (let i = 0; i < parts.length; i += 2) leaves.push({ deviceId: text(parts[i]), key: toB64u(parts[i + 1]) });
    return leaves;
  });
  return { by: by[0], added, removed };
}

/** What a person's signed key log says of a leaf: it names it, it did once, it never did, or the log cannot be read. */
export type Listing = "now" | "before" | "never" | "unreadable";

export interface ChangeFacts {
  /** The epoch the commit was made in. */
  epoch: number;
  /** The group as the server has it, read after the commit was stored. */
  state: GroupState;
  /** This device's own person. */
  me: string | undefined;
  /** The devices of the tree before the commit. */
  tree: string[];
  /** The owners and moderators as this device last saw them. */
  seenAdmins: readonly string[];
  /** In a group of a server: the people this device knows to be in it, or to be let in. */
  known: readonly string[];
  /** Whose a device is, as far as the server lists it or this device remembers. */
  ownerOf(deviceId: string): string | undefined;
  listing(userId: string, leaf: Leaf): Promise<Listing>;
}

/** Why this device does not apply the commit, or null when it does. */
export async function refusalOf(change: Change, facts: ChangeFacts): Promise<string | null> {
  const { epoch, state } = facts;
  const listed = new Map(state.devices.map((d) => [d.deviceId, d]));
  for (const leaf of change.removed) {
    const row = listed.get(leaf.deviceId);
    if (row && row.addedEpoch <= epoch) return "it removes a device the server was not told it removes";
  }
  if (change.added.length === 0) return null;

  // The group has taken a commit after this one
  const past = state.epoch > epoch + 1;
  // The person who made it: nobody, when this device cannot tell
  const committer = facts.ownerOf(change.by.deviceId);
  const theirs = committer ? await facts.listing(committer, change.by) : null;
  if (theirs === "never") return "the device that made it is not the one it says";
  // Their log is given no more (they left, or their account went), or this device never knew them and the list holds them no longer
  const departed = !!state.serverId && (theirs === "unreadable" || (!committer && past));

  const admin = !!committer && ((state.admins ?? []).includes(committer) || facts.seenAdmins.includes(committer));
  for (const leaf of change.added) {
    let owner = facts.ownerOf(leaf.deviceId);
    let listing: Listing = "unreadable";
    if (owner) {
      listing = await facts.listing(owner, leaf);
      if (listing === "never") return "it adds a device that is not the one it says";
    } else {
      // A device the server does not list and this one never saw: its maker's own, this person's, or that of anybody else who is in
      // the group or was let in, who revoked it before this device read of it. Whose log names it with this key has signed for it
      const people = [committer, facts.me, ...facts.tree.map((id) => facts.ownerOf(id)), ...facts.known];
      for (const person of new Set(people)) {
        if (!person) continue;
        const said = await facts.listing(person, leaf);
        if (said === "now" || said === "before") {
          owner = person;
          listing = said;
          break;
        }
      }
    }
    const row = listed.get(leaf.deviceId);
    if (departed && !row) continue;
    const told = row?.addedEpoch === epoch + 1;
    const own = !!owner && owner === committer;
    if (!(past && told) && !own && !(state.serverId ? admin : owner)) return "it was made by someone who may not add that device";
    // The newest commit's additions are all on the server's list, unless a device was revoked since (which takes it off its
    // person's signed list first). Anything else was left out of what the server was told. A restarted group drops rows itself.
    if (!state.closed && state.epoch === epoch + 1 && listing !== "before" && !told) {
      return "it adds a device the server was not told it adds";
    }
  }
  return null;
}
