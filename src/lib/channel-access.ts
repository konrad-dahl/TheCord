import { MemberRole, type Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { roleCanModerate } from "./moderation";
import { channelOrder } from "./realtime/channel";
import { e2eeEnabled } from "./e2ee-server/flag";
import type { Audience } from "./realtime/bus";

/**
 * Who may read a channel: the one rule, and every reader of a channel asks it.
 *
 * A public channel is read by every member of its server. A private channel (Channel.isPrivate) is read by the members
 * listed on it (ChannelMember) and, until `E2EE_ENABLED=true`, by the server's owner and moderators, who see every
 * channel by role. Once the encryption is on no role reads a private channel: the owner and a moderator read it only when
 * they are listed on it, like anyone else, because a private channel is a group of the devices of its listed members and a
 * moderator who read it by role would be a device in every such group (audit F-12, D-0417: no hidden moderator access).
 * To anyone who may not read it it does not exist: the routes answer "Channel not found" for it exactly as for an id that was never made,
 * and it is left out of the channel list, the unread counts, the search results, the mentions, the notifications, the
 * attachments and the real-time stream. The list is by membership, so a member who is removed from the server
 * loses their place on the list with it, and a role change takes effect on the next question: nothing is cached.
 *
 * The database is asked on every call. A route that publishes an event about a channel asks `channelAudience` for who
 * may hear it, so the stream (see `isFor` in realtime/bus.ts) needs no question of its own.
 */

/** The database as these helpers use it; a transaction client works too, so a check can sit inside the write it guards. */
type Db = Pick<Prisma.TransactionClient, "channel" | "member" | "channelMember">;

/** The roles that read every channel of their server, private or not, while the encryption is off. */
const STAFF_ROLES: MemberRole[] = [MemberRole.OWNER, MemberRole.MODERATOR];

/**
 * Whether the owner and the moderators read every private channel by role. They do while the encryption is off, as before;
 * with `E2EE_ENABLED=true` they do not, and only a listing lets them in. Read on every call, like the rest of this file.
 */
export function staffReadByRole(): boolean {
  return !e2eeEnabled();
}

/**
 * The rule itself, with the facts it needs: whether the channel is private, the person's role in its server (they are
 * a member; whoever is not never reaches this) and whether they are listed on the channel. Everything below asks it.
 */
export function mayReadChannel(facts: { isPrivate: boolean; role: MemberRole; listed: boolean }): boolean {
  if (!facts.isPrivate) return true;
  return (staffReadByRole() && roleCanModerate(facts.role)) || facts.listed;
}

/** What a question about one channel finds out: the channel (null when this person may not read it) and why not. */
async function findChannelFor(db: Db, userId: string, channelId: string, serverId?: string) {
  const channel = await db.channel.findFirst({
    where: serverId === undefined ? { id: channelId } : { id: channelId, serverId },
    select: { id: true, isPrivate: true, serverId: true },
  });
  if (!channel) return null;

  const member = await db.member.findFirst({ where: { userId, serverId: channel.serverId }, select: { id: true, role: true } });
  if (!member) return null;

  // A listing only matters for a guest of a private channel (and for staff once no role reads one): a public one needs no list
  const asksList = channel.isPrivate && !(staffReadByRole() && roleCanModerate(member.role));
  const listed = asksList
    ? (await db.channelMember.findUnique({ where: { channelId_memberId: { channelId: channel.id, memberId: member.id } }, select: { memberId: true } })) !== null
    : false;

  return mayReadChannel({ isPrivate: channel.isPrivate, role: member.role, listed }) ? channel : null;
}

/** Whether this person may read this channel. A channel that does not exist, and a person who is not in its server, read nothing. */
export async function canReadChannel(userId: string, channelId: string, db: Db = prisma): Promise<boolean> {
  return (await findChannelFor(db, userId, channelId)) !== null;
}

/**
 * The channel when this person may read it and it belongs to this server, otherwise null. The routes use this where
 * they used to look the channel up by id and server: a null answers 404 "Channel not found" whether the channel is
 * missing, belongs to another server or is private to someone else.
 */
export async function findReadableChannel(userId: string, serverId: string, channelId: string, db: Db = prisma) {
  return findChannelFor(db, userId, channelId, serverId);
}

/** The ids of the channels of a server this person reads, in no particular order. A person outside the server reads none. */
export async function readableChannelIds(userId: string, serverId: string, db: Db = prisma): Promise<string[]> {
  const member = await db.member.findFirst({ where: { userId, serverId }, select: { id: true, role: true } });
  if (!member) return [];

  const channels = await db.channel.findMany({
    where: { serverId },
    select: { id: true, isPrivate: true, members: { where: { memberId: member.id }, select: { memberId: true } } },
  });
  return channels
    .filter((channel) => mayReadChannel({ isPrivate: channel.isPrivate, role: member.role, listed: channel.members.length > 0 }))
    .map((channel) => channel.id);
}

/**
 * The channels of a server this person reads, as full rows in the order the list is shown (see channelOrder). A person
 * outside the server reads none. This is the list every page and route that shows channels is built from.
 */
export async function listReadableChannels(userId: string, serverId: string, db: Db = prisma) {
  const member = await db.member.findFirst({ where: { userId, serverId }, select: { id: true, role: true } });
  if (!member) return [];

  const channels = await db.channel.findMany({
    where: { serverId },
    orderBy: channelOrder,
    include: { members: { where: { memberId: member.id }, select: { memberId: true } } },
  });
  return channels
    .filter((channel) => mayReadChannel({ isPrivate: channel.isPrivate, role: member.role, listed: channel.members.length > 0 }))
    .map(({ members, ...channel }) => {
      void members;
      return channel;
    });
}

/**
 * Who may hear an event about this channel, as the real-time bus wants it: null for a public channel (every member of
 * the server), otherwise the user ids of the owner and the moderators and of the members listed on it. A channel that
 * is gone has nobody. Ask it when the event is published, so it is the list as it is at that moment.
 */
export async function channelAudience(channelId: string, db: Db = prisma): Promise<Audience> {
  const channel = await db.channel.findUnique({
    where: { id: channelId },
    select: { serverId: true, isPrivate: true, members: { select: { member: { select: { userId: true } } } } },
  });
  if (!channel) return [];
  if (!channel.isPrivate) return null;

  const staff = staffReadByRole() ? await db.member.findMany({ where: { serverId: channel.serverId, role: { in: STAFF_ROLES } }, select: { userId: true } }) : [];
  return [...new Set([...staff.map((member) => member.userId), ...channel.members.map((row) => row.member.userId)])];
}

/** Every user id of a server's members: the audience of a public channel, written out. */
export async function serverUserIds(serverId: string, db: Db = prisma): Promise<string[]> {
  const members = await db.member.findMany({ where: { serverId }, select: { userId: true } });
  return members.map((member) => member.userId);
}

/** An audience written out as user ids; `everyone` is who a public channel reaches. */
export function audienceIds(audience: Audience, everyone: readonly string[]): string[] {
  return audience === null ? [...everyone] : [...audience];
}

/** Of these people, the ones who may read the channel: a mention of anyone else must not notify them. */
export async function filterChannelReaders(channelId: string, userIds: readonly string[], db: Db = prisma): Promise<string[]> {
  const audience = await channelAudience(channelId, db);
  if (audience === null) return [...userIds];
  const allowed = new Set(audience);
  return userIds.filter((id) => allowed.has(id));
}

/** A list of people for a private channel names someone who is not a member of the server. */
export class UnknownMemberError extends Error {
  constructor() {
    super("A person on the list is not a member of this server");
    this.name = "UnknownMemberError";
  }
}

/**
 * The memberships to write for a list of user ids: each has to be a member of this server (else UnknownMemberError). While the
 * encryption is off the owner and the moderators are left out, since they read every channel and a row for them would only
 * linger and let a person keep a private channel after being made a guest again. Once it is on they are kept: a listing is
 * the only way a role reads a private channel, so it is written as asked and is what the channel's group is made from.
 */
export async function listedMemberIds(serverId: string, userIds: readonly string[], db: Db = prisma): Promise<string[]> {
  const wanted = [...new Set(userIds)];
  if (wanted.length === 0) return [];
  const members = await db.member.findMany({ where: { serverId, userId: { in: wanted } }, select: { id: true, role: true } });
  if (members.length !== wanted.length) throw new UnknownMemberError();
  return members.filter((member) => !staffReadByRole() || !roleCanModerate(member.role)).map((member) => member.id);
}

/** Make the members listed on a channel exactly these (memberships of its server): the others are removed, the new ones added. */
export async function setChannelMembers(channelId: string, memberIds: readonly string[], db: Db = prisma): Promise<void> {
  await db.channelMember.deleteMany({ where: { channelId, memberId: { notIn: [...memberIds] } } });
  if (memberIds.length > 0) {
    await db.channelMember.createMany({ data: memberIds.map((memberId) => ({ channelId, memberId })), skipDuplicates: true });
  }
}

/** The user ids of the guests listed on a channel, for the owner and the moderators who edit the list. */
export async function listedUserIds(channelId: string, db: Db = prisma): Promise<string[]> {
  const rows = await db.channelMember.findMany({ where: { channelId }, select: { member: { select: { userId: true } } } });
  return rows.map((row) => row.member.userId);
}
