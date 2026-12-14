import type { ClientMessage } from "@/components/chat/ChatContainer";
import type { RealtimeEvent } from "./bus";

/**
 * How the message list takes in what the server tells it: the recent page fetched on every (re)connect, and the
 * stream's events. Pure functions, so the list stays correct whichever of the two arrives first or twice.
 * Messages are matched by id; an optimistic message that is still being sent is matched by its clientId.
 */

/** Oldest first: sent time, then the sender's sequence, then clientId (the order the list has always had). */
export function compareMessages(a: ClientMessage, b: ClientMessage): number {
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
export function applyRealtimeEvent(list: ClientMessage[], event: RealtimeEvent): ClientMessage[] {
  switch (event.type) {
    case "message.created":
      return upsert(list, { ...event.message, status: "SENT" }, true);

    case "message.updated":
      return upsert(list, { ...event.message, status: "SENT" }, false);

    case "message.deleted":
      return list.some((m) => m.id === event.message.id)
        ? list.filter((m) => m.id !== event.message.id)
        : list;

    case "member.removed":
      // The database detaches a removed member's messages from them; the list shows the same.
      return list.some((m) => m.member?.id === event.memberId)
        ? list.map((m) => (m.member?.id === event.memberId ? { ...m, member: null } : m))
        : list;

    default:
      // A channel event changes the list of channels (see channel.ts), never the messages of one.
      return list;
  }
}

/**
 * Insert or replace one message. A message already in the list is replaced where it stands, and a duplicate create
 * changes nothing. A message that is new to the list is inserted in order, with one exception: an edit of a message
 * older than everything loaded is ignored. Inserting it would leave a gap between it and the oldest loaded
 * message, and "load older" would skip the messages in that gap. It arrives with the page that holds it.
 */
function upsert(list: ClientMessage[], incoming: ClientMessage, isCreate: boolean): ClientMessage[] {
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
