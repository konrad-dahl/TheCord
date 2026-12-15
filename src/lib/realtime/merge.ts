import type { ClientMessage } from "@/components/chat/ChatContainer";
import { withReaction, withoutReaction } from "@/lib/reactions";
import { messageAuthor } from "@/lib/message-author";
import type { WireEvent } from "./bus";

/**
 * How the message list takes in what the server tells it: the recent page fetched on every (re)connect, and the
 * stream's events. Pure functions, so the list stays correct whichever of the two arrives first or twice.
 * Messages are matched by id; an optimistic message that is still being sent is matched by its clientId.
 */

/**
 * Oldest first: sent time, then the sender's sequence, then clientId. The time is the server's, stamped when the
 * message is written. A message this client is still sending, or failed to send, has none yet (its time is the
 * device's clock, which may be minutes off): it stays below everything the server has stamped, in the order it was
 * typed, so it does not move when the server's copy takes its place.
 */
export function compareMessages(a: ClientMessage, b: ClientMessage): number {
  const unsentA = a.status !== "SENT";
  const unsentB = b.status !== "SENT";
  if (unsentA !== unsentB) return unsentA ? 1 : -1;
  // Two unsent ones keep the order they were typed in: the same device's clock, then its sequence
  const timeA = new Date(a.sentAt).getTime();
  const timeB = new Date(b.sentAt).getTime();
  if (timeA !== timeB) return timeA - timeB;
  if (a.sequence !== b.sequence) return a.sequence - b.sequence;
  return a.clientId.localeCompare(b.clientId);
}

/**
 * The recent page replaces what the list held, except the messages this client is still sending or failed to send.
 * Used on mount, on every reconnect and by the fallback poll, so a message deleted while the connection was down
 * disappears and one sent meanwhile appears.
 */
export function mergeSnapshot(prev: ClientMessage[], page: ClientMessage[]): ClientMessage[] {
  const local = prev.filter((m) => m.status === "PENDING" || m.status === "FAILED");
  const localClientIds = new Set(local.map((m) => m.clientId));
  const fromServer = page
    .filter((m) => !localClientIds.has(m.clientId))
    .map((m) => ({ ...m, status: "SENT" as const }));
  return [...local, ...fromServer].sort(compareMessages);
}

/**
 * Apply one stream event to the list. Applying the same event twice gives the same list, and an event that changes
 * nothing returns the very same array, so React skips the render.
 */
export function applyRealtimeEvent(list: ClientMessage[], event: WireEvent): ClientMessage[] {
  switch (event.type) {
    case "message.created":
      return upsert(list, { ...event.message, status: "SENT" }, true);

    case "message.updated":
    case "message.pinned":
    case "message.unpinned":
      return upsert(list, { ...event.message, status: "SENT" }, false);

    case "message.deleted":
      return withoutMessage(list, event.message.id);

    case "reaction.added":
    case "reaction.removed": {
      const target = list.find((m) => m.id === event.messageId);
      if (!target) return list;
      const before = target.reactions ?? [];
      const after =
        event.type === "reaction.added"
          ? withReaction(before, event.emoji, event.user)
          : withoutReaction(before, event.emoji, event.user.id);
      return after === before ? list : list.map((m) => (m === target ? { ...m, reactions: after } : m));
    }

    case "member.removed": {
      // The database detaches a removed member's messages from the membership and keeps their author; a deleted
      // account takes the author too. The list shows the same.
      const hit = (m: ClientMessage) => m.member?.id === event.memberId || (event.accountDeleted === true && messageAuthor(m)?.id === event.userId);
      return list.some(hit)
        ? list.map((m) => {
            if (!hit(m)) return m;
            const author = event.accountDeleted ? null : messageAuthor(m);
            return { ...m, member: m.member?.id === event.memberId ? null : m.member, author };
          })
        : list;
    }

    default:
      // A channel event changes the list of channels (see channel.ts), never the messages of one.
      return list;
  }
}

/**
 * The list without one message. The replies to it stay and read "Original message deleted": the database sets their
 * link to null and keeps the mark, and the list does the same, so no reload is needed to see it.
 */
export function withoutMessage(list: ClientMessage[], id: string): ClientMessage[] {
  if (!list.some((m) => m.id === id || m.replyToId === id)) return list;
  return list
    .filter((m) => m.id !== id)
    .map((m) => (m.replyToId === id ? { ...m, replyToId: null, replyTo: null, replyToDeleted: true } : m));
}

/**
 * Insert or replace one message. A message already in the list is replaced where it stands, and a duplicate create
 * changes nothing. A message that is new to the list is inserted in order, with one exception: an edit of a message
 * older than everything loaded is ignored. Inserting it would leave a gap between it and the oldest loaded
 * message, and "load older" would skip the messages in that gap. It arrives with the page that holds it.
 */
export function upsert(list: ClientMessage[], incoming: ClientMessage, isCreate: boolean): ClientMessage[] {
  const byId = list.find((m) => m.id === incoming.id);
  if (byId) return isCreate ? list : list.map((m) => (m === byId ? incoming : m));

  // The sender's own optimistic copy carries the same clientId under a temporary id; it becomes the real message.
  const byClientId = list.find((m) => m.clientId === incoming.clientId);
  if (byClientId) {
    return list.map((m) => (m === byClientId ? incoming : m)).sort(compareMessages);
  }

  if (!isCreate) {
    const oldestLoaded = list.find((m) => m.status === "SENT");
    if (oldestLoaded && compareMessages(incoming, oldestLoaded) < 0) return list;
  }
  return [...list, incoming].sort(compareMessages);
}
