import type { MemberRole, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { mayReadChannel } from "@/lib/channel-access";
import { applyLevel, levelFor, type SettingRow } from "@/lib/notification-levels";
import { settingsSelect } from "@/lib/notification-settings";

/**
 * Unread state, computed on the server for one member. A message is unread for a member when its server-set
 * createdAt is after the member's lastReadAt for that channel and someone else wrote it. A member with no
 * ChannelRead row has read nothing older than their own membership, so joining never shows a server's history as
 * unread; and a marker that is older than the membership counts as the membership's day.
 *
 * The person's notification settings (notification-levels.ts) have the last word on what shows: a muted channel has
 * nothing unread and no count, and a channel set to mentions only is unread only for a mention of the person or a
 * reply to one of their messages. They only narrow what a person already reads, never widen it.
 */

export interface ChannelUnread {
  unread: boolean;
  mentions: number;
}

/**
 * What the queries need of a membership: who it is, its role and its day, the channels of its server and its read
 * markers. A channel comes with whether it is private and whether this person is listed on it (`members`, read for this
 * person alone), because a channel the person cannot read has no unread state and is left out of every count. The
 * membership's notification settings come with it.
 */
export interface MembershipForUnread {
  id: string;
  userId: string;
  serverId: string;
  role: MemberRole;
  createdAt: Date;
  reads: { channelId: string; lastReadAt: Date }[];
  notifications: SettingRow[];
  server: { channels: { id: string; isPrivate: boolean; members: { memberId: string }[] }[] };
}

/** The channels of a membership's server that its person may read: the rule of canReadChannel, applied to what was loaded. */
export function readableChannels(member: MembershipForUnread): { id: string }[] {
  return member.server.channels.filter((channel) =>
    mayReadChannel({ isPrivate: channel.isPrivate, role: member.role, listed: channel.members.length > 0 }),
  );
}

/** The moment a member has read up to in one channel: their marker, never earlier than their membership began. */
export function readBaseline(memberCreatedAt: Date, lastReadAt: Date | null | undefined): Date {
  return lastReadAt && lastReadAt.getTime() > memberCreatedAt.getTime() ? lastReadAt : memberCreatedAt;
}

/** The where clause for the messages that are unread for these memberships: newer than the baseline, by someone else. */
export function unreadWhere(memberships: MembershipForUnread[]): Prisma.MessageWhereInput {
  return {
    OR: memberships.flatMap((member) =>
      readableChannels(member).map((channel) => ({
        channelId: channel.id,
        createdAt: {
          gt: readBaseline(member.createdAt, member.reads.find((r) => r.channelId === channel.id)?.lastReadAt),
        },
        // Their own messages are never unread. A message whose author is gone (memberId null) is someone else's.
        OR: [{ memberId: null }, { memberId: { not: member.id } }],
      })),
    ),
  };
}

/**
 * Unread state of every channel of the given memberships, which must all belong to one person. Three grouped queries
 * (unread messages per channel, those among them that mention the person and those that answer one of the person's
 * messages), whatever the number of servers. The person's notification settings are applied last.
 * The result is keyed by channel id, with a row for every channel of every server given that the person may read: a
 * private channel they are not on has no row, so it is in no count and no mark.
 */
export async function unreadByChannel(memberships: MembershipForUnread[]): Promise<Map<string, ChannelUnread>> {
  const result = new Map<string, ChannelUnread>();
  for (const member of memberships) {
    for (const channel of readableChannels(member)) result.set(channel.id, { unread: false, mentions: 0 });
  }
  if (result.size === 0) return result;

  const where = unreadWhere(memberships);
  const userId = memberships[0].userId;

  const [unread, mentioned, answered] = await Promise.all([
    prisma.message.groupBy({ by: ["channelId"], where, _count: { _all: true } }),
    prisma.message.groupBy({
      by: ["channelId"],
      where: { AND: [where, { mentions: { some: { userId } } }] },
      _count: { _all: true },
    }),
    // A reply is always in the channel of its original, so the original's author is the person across every server
    prisma.message.groupBy({
      by: ["channelId"],
      where: { AND: [where, { replyTo: { member: { userId } } }] },
      _count: { _all: true },
    }),
  ]);

  const counts = new Map<string, { unread: number; mentions: number; replies: number }>();
  const countsOf = (channelId: string) => {
    let entry = counts.get(channelId);
    if (!entry) counts.set(channelId, (entry = { unread: 0, mentions: 0, replies: 0 }));
    return entry;
  };
  for (const row of unread) countsOf(row.channelId).unread = row._count._all;
  for (const row of mentioned) countsOf(row.channelId).mentions = row._count._all;
  for (const row of answered) countsOf(row.channelId).replies = row._count._all;

  for (const member of memberships) {
    for (const channel of readableChannels(member)) {
      const level = levelFor(member.notifications, channel.id);
      result.set(channel.id, applyLevel(level, counts.get(channel.id) ?? { unread: 0, mentions: 0, replies: 0 }));
    }
  }
  return result;
}

/** A server's marker on the list: a dot when any channel has unread messages, and the mentions across its channels. */
export function serverUnread(
  channels: { id: string }[],
  byChannel: Map<string, ChannelUnread>,
): { unread: boolean; mentions: number } {
  let unread = false;
  let mentions = 0;
  for (const channel of channels) {
    const state = byChannel.get(channel.id);
    if (!state) continue;
    unread ||= state.unread;
    mentions += state.mentions;
  }
  return { unread, mentions };
}

/** What a query reads of a server's channels for this person: whether each is private and whether they are listed on it. */
export function channelsForUnread(userId: string) {
  return {
    select: { id: true, isPrivate: true, members: { where: { member: { userId } }, select: { memberId: true } } },
  } satisfies Prisma.Server$channelsArgs;
}

/** What a query reads to know a person's membership, its channels and its markers. */
export function membershipForUnread(userId: string) {
  return {
    id: true,
    userId: true,
    serverId: true,
    role: true,
    createdAt: true,
    reads: { select: { channelId: true, lastReadAt: true } },
    notifications: settingsSelect,
    server: { select: { channels: channelsForUnread(userId) } },
  } satisfies Prisma.MemberSelect;
}
