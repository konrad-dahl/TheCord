import type { ClientMessage } from "@/components/chat/ChatContainer";
import { withReaction, withoutReaction } from "@/lib/reactions";
import { messageAuthor } from "@/lib/message-author";
import type { PublicUser } from "@/lib/public-user";

/**
 * How the message list changes between two reads of the device. Pure functions: one that changes nothing returns the very same
 * array, so React skips the render.
 */

/**
 * Oldest first: sent time, then the sender's sequence, then clientId. The time is the server's, stamped when the
 * message is stored. A message this client is still sending, or failed to send, has none yet (its time is the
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

/** The list with this person's reaction put on a message, or taken off it. */
export function withOwnReaction(list: ClientMessage[], messageId: string, emoji: string, user: PublicUser, on: boolean): ClientMessage[] {
  const target = list.find((m) => m.id === messageId);
  if (!target) return list;
  const before = target.reactions ?? [];
  const after = on ? withReaction(before, emoji, user) : withoutReaction(before, emoji, user.id);
  return after === before ? list : list.map((m) => (m === target ? { ...m, reactions: after } : m));
}

/**
 * The list after a membership ended: that member's messages lose the membership and keep their author; a deleted account takes the
 * author too.
 */
export function withoutMembership(list: ClientMessage[], gone: { userId: string; memberId: string; accountDeleted?: boolean }): ClientMessage[] {
  const hit = (m: ClientMessage) => m.member?.id === gone.memberId || (gone.accountDeleted === true && messageAuthor(m)?.id === gone.userId);
  if (!list.some(hit)) return list;
  return list.map((m) => (hit(m) ? { ...m, member: m.member?.id === gone.memberId ? null : m.member, author: gone.accountDeleted ? null : messageAuthor(m) } : m));
}

/**
 * The list without one message. The replies to it stay and read "Original message deleted", as the next read of the device has them.
 */
export function withoutMessage(list: ClientMessage[], id: string): ClientMessage[] {
  if (!list.some((m) => m.id === id || m.replyToId === id)) return list;
  return list
    .filter((m) => m.id !== id)
    .map((m) => (m.replyToId === id ? { ...m, replyToId: null, replyTo: null, replyToDeleted: true } : m));
}
