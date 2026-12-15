import type { ChannelUnread } from "@/lib/unread";
import { tokenIds } from "@/lib/mentions";
import { messageAuthor } from "@/lib/message-author";
import { resolveLevel, type ServerSettings } from "@/lib/notification-levels";
import type { WireEvent } from "./bus";

/**
 * The client's picture of what is unread in one server: a channel id mapped to its state. The server's answer
 * (GET /api/servers/[id]/unread) replaces it; the stream's events move it between two answers. Pure functions, like
 * merge.ts and channel.ts, so the same events give the same picture whichever order a page and the stream arrive in.
 */
export type UnreadMap = Record<string, ChannelUnread>;

/** Whether a message's text mentions this person: it holds their token. */
export function mentionsUser(content: string, userId: string): boolean {
  return tokenIds(content).includes(userId);
}

/** What the viewer is looking at right now, as far as unread goes. */
export interface Viewing {
  /** The viewer's own user id. */
  userId: string;
  /** The viewer's notification settings for this server: a muted channel is never unread, a mentions-only one only for a mention or a reply. */
  settings?: ServerSettings;
  /** Whether this channel is open, the tab is visible and the list is scrolled to its newest message. */
  isSeen: (channelId: string) => boolean;
}

/**
 * The picture after one stream event. A message from someone else marks its channel unread, and adds a mention when it
 * mentions the viewer, unless the viewer is looking at the channel's newest message (the client then posts the read
 * instead). The viewer's own messages are never unread, and the viewer's notification settings for the channel decide
 * whether the message counts at all (see notification-levels.ts), the same rule the server applies to its answer. A deleted channel leaves the picture. channel.read is not
 * applied here: the server's answer after it is the truth, since messages newer than the marker stay unread.
 */
export function applyUnreadEvent(map: UnreadMap, event: WireEvent, viewing: Viewing): UnreadMap {
  switch (event.type) {
    case "message.created": {
      const { message } = event;
      if (messageAuthor(message)?.id === viewing.userId) return map;
      if (viewing.isSeen(message.channelId)) return map;
      const { level } = resolveLevel(viewing.settings ?? { server: null, channels: {} }, message.channelId);
      if (level === "MUTED") return map;
      const mention = mentionsUser(message.content, viewing.userId) ? 1 : 0;
      const reply = message.replyTo?.author?.id === viewing.userId;
      if (level === "MENTIONS" && !mention && !reply) return map;
      const current = map[message.channelId] ?? { unread: false, mentions: 0 };
      return { ...map, [message.channelId]: { unread: true, mentions: current.mentions + mention } };
    }

    case "channel.deleted": {
      if (!(event.channel.id in map)) return map;
      const rest = { ...map };
      delete rest[event.channel.id];
      return rest;
    }

    default:
      return map;
  }
}

/** The picture with one channel read. A channel with nothing unread returns the very same map. */
export function clearChannel(map: UnreadMap, channelId: string): UnreadMap {
  const current = map[channelId];
  if (!current || (!current.unread && current.mentions === 0)) return map;
  return { ...map, [channelId]: { unread: false, mentions: 0 } };
}

/** The mentions across the channels of the picture. */
export function totalMentions(map: UnreadMap): number {
  return Object.values(map).reduce((sum, state) => sum + state.mentions, 0);
}

/** The text of the tab's title with the mention total in front: "(3) TheCord". Zero leaves the title as it is. */
export function titleWithMentions(title: string, mentions: number): string {
  const bare = title.replace(/^\(\d+\) /, "");
  return mentions > 0 ? `(${mentions}) ${bare}` : bare;
}
