/**
 * The user-scoped half of the real-time bus: events that belong to people and not to a server. A message stored in an encrypted
 * group goes to the people who have a device in it, wherever they are in the app (the per-server stream only reaches a person who
 * has that server's page open), and a changed setting to the person who changed it. The server bus in
 * bus.ts is keyed by server and is left as it was; this one is keyed by user id, and the stream route
 * (GET /api/me/stream) is its only listener.
 *
 * Like bus.ts it lives in this process. If the app ever runs as more than one instance, publishToUsers and
 * subscribeUser are the two functions to reimplement; no route and no component changes.
 */

export type DirectEvent =
  /** The person changed their notification settings for a server (on this device or another): their open pages ask again. */
  | { type: "notifications.changed"; serverId: string }
  /**
   * How many people wait to be let into a server, told to its owner and its moderators when somebody asks or is answered, and for each of
   * their servers when a stream opens (src/lib/join-waiting.ts). The number and the server's id, and nobody's name.
   */
  | { type: "join.waiting"; serverId: string; waiting: number }
  /**
   * A new device of this person asked an existing one to certify it (end-to-end encryption, E2EE_ENABLED): their other devices
   * show the request. It carries the request's id and nothing else; the bytes are fetched from GET /api/e2ee/enrolments.
   */
  | { type: "e2ee.enrolment.requested"; id: string }
  /** A device approved the request: the device that made it fetches the answer. */
  | { type: "e2ee.enrolment.approved"; id: string }
  /** A device of this person published its first key packages: their other devices can now add it to the groups they are in. */
  | { type: "e2ee.device.ready"; deviceId: string }
  /**
   * A message was stored in an encrypted group the person has a device in: the group, the message's number, the epoch it was
   * encrypted in and the ciphertext, as `GET .../messages` would answer them, so a device that is up to date takes it in with no
   * request. No sender, no kind and no text: the server holds none to tell.
   */
  | { type: "e2ee.message"; groupId: string; seq: number; epoch: number; ciphertext: string; createdAt: string }
  /**
   * Something was added to the signed key log of this person, or of one who shares a server with them: a device that holds a key
   * read from that log reads the log again before it trusts the key once more. It names the person and nothing else.
   */
  | { type: "e2ee.keys.changed"; userId: string }
  /**
   * A commit was stored in an encrypted group the person has a device in: the group and the epoch it is in now. A device that
   * holds keys of an earlier epoch (a call's) reads the commits and derives them again. It carries no key material.
   */
  | { type: "e2ee.epoch"; groupId: string; epoch: number }
  /**
   * A person who is in an encrypted group of a server no longer qualifies for it (kicked, banned, left, demoted off a private
   * channel's list). It goes to the owners and moderators who are in the group, and for the server's own group also to the
   * people in one of its voice rooms who have a device in it. It names the group and nothing else, and means: read
   * `GET /api/e2ee/groups/[groupId]` and commit the removal of `pendingRemovals`.
   */
  | { type: "e2ee.removal"; groupId: string }
  /** A person asked to join a group (through an invite that was approved): the admins of the group admit their devices with a commit. */
  | { type: "e2ee.join.requested"; groupId: string }
  /** An owner or a moderator approved this person's request to join a server: their device asks into its groups (`GET /api/e2ee/servers/[serverId]/groups`, then `requestJoin`). */
  | { type: "e2ee.join.approved"; serverId: string }
  /**
   * An owner's or a moderator's device added this person's device to the group of a server (a commit with adds): the page that was
   * waiting to be added reads the group and opens. It goes only to the people whose devices were added and names the server, like
   * `e2ee.join.approved`, and nothing more.
   */
  | { type: "e2ee.join.admitted"; serverId: string }
  /**
   * The server's owner restarted one of its encrypted groups: a page with the server open reads what the closed group still
   * holds, then makes the new group or asks into it. It names the server and nothing more; for a private channel's group it
   * goes to the listed people and the owner only.
   */
  | { type: "e2ee.group.restarted"; serverId: string };

export type DirectHandler = (event: DirectEvent) => void;

type Subscribers = Map<string, Set<DirectHandler>>;

// Held on globalThis, like the server bus, so every route bundle shares one.
const globalForBus = globalThis as unknown as { thecordUserBus?: Subscribers };
const subscribers: Subscribers = (globalForBus.thecordUserBus ??= new Map());

/** Deliver an event to every open connection of each of these people. Nobody else hears it. */
export function publishToUsers(userIds: readonly (string | null)[], event: DirectEvent): void {
  for (const userId of new Set(userIds)) {
    if (!userId) continue;
    const handlers = subscribers.get(userId);
    if (!handlers) continue;
    // A copy, so a handler that unsubscribes while we deliver does not change who is left to hear it.
    for (const handler of [...handlers]) {
      // The write has already committed; one broken subscriber must not fail it or starve the others.
      try {
        handler(event);
      } catch (error) {
        console.error("Realtime subscriber failed:", error);
      }
    }
  }
}

/** Listen to one person's events. Returns the function that stops the listening. */
export function subscribeUser(userId: string, handler: DirectHandler): () => void {
  let handlers = subscribers.get(userId);
  if (!handlers) {
    handlers = new Set();
    subscribers.set(userId, handlers);
  }
  handlers.add(handler);

  return () => {
    const current = subscribers.get(userId);
    if (!current) return;
    current.delete(handler);
    if (current.size === 0) subscribers.delete(userId);
  };
}
