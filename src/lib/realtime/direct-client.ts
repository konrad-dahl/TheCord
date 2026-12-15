import type { ClientMessage } from "@/components/chat/ChatContainer";
import type { ConversationSummary } from "@/lib/direct";
import type { DirectEvent, DirectMessageWire } from "./direct";
import { excerpt } from "@/lib/reply";
import { upsert } from "./merge";

/**
 * How the browser holds direct messages. A direct message is shown by the channel chat's message list, so it becomes
 * a ClientMessage: its author is the "member" (every person is a plain participant, with no server role), and the
 * conversation id stands where a channel id would. The functions are pure, so the list stays correct whichever of the
 * fetched page and the stream's events arrives first or twice.
 */

/** A direct message as the shared message list takes it. */
export function toClientMessage(message: DirectMessageWire): ClientMessage {
  return {
    id: message.id,
    clientId: message.clientId,
    content: message.content,
    sentAt: message.sentAt,
    sequence: message.sequence,
    status: "SENT",
    serverId: "",
    channelId: message.conversationId,
    member: message.author ? { id: message.author.id, role: "GUEST", user: message.author } : null,
    author: message.author,
    createdAt: message.createdAt,
    replyToId: null,
    replyTo: null,
    replyToDeleted: false,
    editedAt: message.editedAt,
    reactions: [],
    attachments: message.attachments ?? [],
  };
}

/**
 * Apply one stream event to the messages of the open conversation. An event of another conversation changes nothing,
 * and an event that changes nothing returns the very same array, so React skips the render.
 */
export function applyDirectMessageEvent(list: ClientMessage[], event: DirectEvent, conversationId: string): ClientMessage[] {
  switch (event.type) {
    case "dm.created":
      return event.message.conversationId === conversationId ? upsert(list, toClientMessage(event.message), true) : list;
    case "dm.updated":
      return event.message.conversationId === conversationId ? upsert(list, toClientMessage(event.message), false) : list;
    case "dm.deleted":
      return event.message.conversationId === conversationId && list.some((m) => m.id === event.message.id)
        ? list.filter((m) => m.id !== event.message.id)
        : list;
    default:
      return list;
  }
}

/** Newest message first, as the list of conversations shows them; a conversation without a message goes last. */
export function sortConversations(list: ConversationSummary[]): ConversationSummary[] {
  return [...list].sort((a, b) => (b.last?.sentAt ?? "").localeCompare(a.last?.sentAt ?? ""));
}

/**
 * Apply one stream event to the list of conversations. A message in a conversation the list does not hold returns
 * null: the caller fetches the list again, which also brings the other person's name. `viewerId` is who is looking, and
 * `seeing` says whether a conversation is on screen and at its newest message (a message there is read as it arrives).
 */
export function applyDirectListEvent(
  list: ConversationSummary[],
  event: DirectEvent,
  viewerId: string,
  seeing: (conversationId: string) => boolean,
): ConversationSummary[] | null {
  if (event.type === "dm.created") {
    const known = list.find((c) => c.id === event.message.conversationId);
    if (!known) return null;
    // The same event twice, or a message older than the one shown, leaves the row as it is
    if (known.last && known.last.sentAt >= event.message.sentAt) return list;
    const mine = event.message.author?.id === viewerId;
    const row: ConversationSummary = {
      ...known,
      last: { excerpt: excerpt(event.message.content), sentAt: event.message.sentAt, authorId: event.message.author?.id ?? null },
      unread: mine || seeing(known.id) ? known.unread : known.unread + 1,
    };
    return sortConversations(list.map((c) => (c.id === known.id ? row : c)));
  }
  return list;
}
