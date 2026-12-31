import { tokenIds } from "@/lib/mentions";

/** What is unread in one channel, after the person's notification level for it. */
export interface ChannelUnread {
  unread: boolean;
  mentions: number;
}

/**
 * The page's picture of what is unread in one server: a channel id mapped to its state. The person's device counts it from the
 * messages it has opened, and its answer replaces the picture. Pure functions, like merge.ts and channel.ts.
 */
export type UnreadMap = Record<string, ChannelUnread>;

/** Whether a message's text mentions this person: it holds their token. */
export function mentionsUser(content: string, userId: string): boolean {
  return tokenIds(content).includes(userId);
}

/** The picture without a channel that is gone. One the picture does not hold returns the very same map. */
export function withoutChannel(map: UnreadMap, channelId: string): UnreadMap {
  if (!(channelId in map)) return map;
  const rest = { ...map };
  delete rest[channelId];
  return rest;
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
