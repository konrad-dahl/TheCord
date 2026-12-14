import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Unread state, computed on the server for one member. A message is unread for a member when its server-set
 * createdAt is after the member's lastReadAt for that channel and someone else wrote it. A member with no
 * ChannelRead row has read nothing older than their own membership, so joining never shows a server's history as
 * unread; and a marker that is older than the membership counts as the membership's day.
 */

export interface ChannelUnread {
  unread: boolean;
  mentions: number;
}

/** What the queries need of a membership: who it is, its day, the channels of its server and its read markers. */
export interface MembershipForUnread {
  id: string;
  userId: string;
  serverId: string;
  createdAt: Date;
  reads: { channelId: string; lastReadAt: Date }[];
  server: { channels: { id: string }[] };
}

/** The moment a member has read up to in one channel: their marker, never earlier than their membership began. */
export function readBaseline(memberCreatedAt: Date, lastReadAt: Date | null | undefined): Date {
  return lastReadAt && lastReadAt.getTime() > memberCreatedAt.getTime() ? lastReadAt : memberCreatedAt;
}

/** The where clause for the messages that are unread for these memberships: newer than the baseline, by someone else. */
export function unreadWhere(memberships: MembershipForUnread[]): Prisma.MessageWhereInput {
  return {
    OR: memberships.flatMap((member) =>
      member.server.channels.map((channel) => ({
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
 * Unread state of every channel of the given memberships, which must all belong to one person. Two grouped queries
 * (unread messages per channel, and those among them that mention the person), whatever the number of servers.
 * The result is keyed by channel id, with a row for every channel of every server given.
 */
export async function unreadByChannel(memberships: MembershipForUnread[]): Promise<Map<string, ChannelUnread>> {
  const result = new Map<string, ChannelUnread>();
  for (const member of memberships) {
    for (const channel of member.server.channels) result.set(channel.id, { unread: false, mentions: 0 });
  }
  if (result.size === 0) return result;

  const where = unreadWhere(memberships);
  const userId = memberships[0].userId;

  const [unread, mentioned] = await Promise.all([
    prisma.message.groupBy({ by: ["channelId"], where, _count: { _all: true } }),
    prisma.message.groupBy({
      by: ["channelId"],
      where: { AND: [where, { mentions: { some: { userId } } }] },
      _count: { _all: true },
    }),
  ]);

  for (const row of unread) {
    const entry = result.get(row.channelId);
    if (entry) entry.unread = row._count._all > 0;
  }
  for (const row of mentioned) {
    const entry = result.get(row.channelId);
    if (entry) entry.mentions = row._count._all;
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

/** What a query reads to know a membership's channels and markers. */
export const membershipForUnread = {
  id: true,
  userId: true,
  serverId: true,
  createdAt: true,
  reads: { select: { channelId: true, lastReadAt: true } },
  server: { select: { channels: { select: { id: true } } } },
} satisfies Prisma.MemberSelect;
