import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { publishToUsers } from "@/lib/realtime/direct";

/**
 * Who a group of a server still lets in, and the removal that follows when a person no longer qualifies (audit 2.2.4, plan
 * step 25). A group of a server holds the devices of its members; a group of a private channel holds the devices of the
 * people listed on the channel. A person who stops qualifying (kicked, banned, left, demoted off a private channel's list, taken
 * off the list, the account deleted) is cut off by the server at once, in the same write that changed their standing: every
 * route holds to `mayBeInGroup` before it answers (most through `groupFor`), so no ciphertext, commit or welcome is served to them from that moment. The tree
 * of the group still holds their leaves. Only a device of the group can take them out (the server cannot make a commit), so the
 * server keeps the list of what is owed (`pendingRemovals`) and tells the admins and those in a call (`announceRemovals`). Any device of the group
 * may make the Remove commit: an admin's when it is told, anyone's before it next sends or when it next reads. The group then
 * moves to the next epoch, which the removed person never gets. A leaf the server has no row for any more (a revoked device, a
 * deleted account) is not on that list, and only an admin's device takes it out (the commit route).
 */

type Db = Pick<Prisma.TransactionClient, "member" | "channelMember" | "e2eeGroupMember" | "e2eeGroup" | "e2eePendingJoin">;

/** The facts about a group these rules read. */
export interface GroupFacts {
  id: string;
  serverId: string | null;
  channelId: string | null;
  closedChannelId?: string | null;
  restartedAt?: Date | null;
}

/**
 * The private channel whose list a group's readers come from: its own, and for a group of a channel that the owner restarted,
 * the channel it was of (the channel is still private, so a person taken off the list reads nothing from it either).
 */
const listedChannel = (group: GroupFacts): string | null => group.channelId ?? (group.restartedAt ? (group.closedChannelId ?? null) : null);

/** The owner and the moderators make the commits of a group of a server; anyone else only what the commit route leaves to them. */
export const isAdminRole = (role: string): boolean => role === "OWNER" || role === "MODERATOR";

/**
 * Which of these people still qualify for the group: members of its server, and for a private channel's group, listed on the
 * channel. A group with no server (a direct conversation, a person's own devices) has no such rule and everyone passes. The
 * answer is a map from the user id to the person's role in the server ("GUEST" for a person with no role to speak of).
 */
export async function qualifying(db: Db, group: GroupFacts, userIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!group.serverId) {
    for (const id of userIds) out.set(id, "GUEST");
    return out;
  }
  const wanted = [...new Set(userIds)];
  if (wanted.length === 0) return out;
  const members = await db.member.findMany({ where: { serverId: group.serverId, userId: { in: wanted } }, select: { id: true, userId: true, role: true } });
  const channelId = listedChannel(group);
  if (!channelId) {
    for (const m of members) out.set(m.userId, m.role);
    return out;
  }
  const listed = await db.channelMember.findMany({ where: { channelId, memberId: { in: members.map((m) => m.id) } }, select: { memberId: true } });
  const ids = new Set(listed.map((row) => row.memberId));
  for (const m of members) if (ids.has(m.id)) out.set(m.userId, m.role);
  return out;
}

/** Whether one person may be in this group now. */
export async function mayBeInGroup(group: GroupFacts, userId: string, db: Db = prisma): Promise<boolean> {
  return (await qualifying(db, group, [userId])).has(userId);
}

/** The role of a person who qualifies for the group, or null. */
export async function roleInGroup(group: GroupFacts, userId: string, db: Db = prisma): Promise<string | null> {
  return (await qualifying(db, group, [userId])).get(userId) ?? null;
}

/**
 * `mayBeInGroup` as a filter, with "has a device in the group" beside it: the groups this person may read, for a query that
 * settles all of it in one statement (`groupFor`). The two state one rule and change together.
 */
export function readableBy(userId: string): Prisma.E2eeGroupWhereInput {
  const inServer = { members: { some: { userId } } };
  const listed = { members: { some: { member: { userId } } } };
  return {
    members: { some: { userId } },
    OR: [
      { serverId: null },
      // A group of the whole server, or one closed when its channel was made public
      { channelId: null, server: inServer, OR: [{ closedChannelId: null }, { restartedAt: null }] },
      { server: inServer, channel: listed },
      // A restarted group of a channel that is still private
      { server: inServer, restartedAt: { not: null }, closedChannel: listed },
    ],
  };
}

/**
 * How many of the people who qualify for a group of a server have no device among `seated`: the people a seat is kept for, so
 * that further devices of others do not fill the group before each of them has had their first in.
 */
export async function peopleWithoutSeat(db: Db, group: GroupFacts, seated: ReadonlySet<string>): Promise<number> {
  if (!group.serverId) return 0;
  const members = await db.member.findMany({ where: { serverId: group.serverId }, select: { userId: true } });
  const without = members.map((m) => m.userId).filter((id) => !seated.has(id));
  return (await qualifying(db, group, without)).size;
}

export interface PendingRemoval {
  deviceId: string;
  userId: string;
}

/** The devices in a group's tree whose people no longer qualify: what a Remove commit owes. Empty for a group with no rule. */
export async function pendingRemovals(group: GroupFacts, db: Db = prisma): Promise<PendingRemoval[]> {
  if (!group.serverId) return [];
  const roster = await db.e2eeGroupMember.findMany({ where: { groupId: group.id }, select: { deviceId: true, userId: true } });
  const ok = await qualifying(db, group, roster.map((r) => r.userId));
  return roster.filter((r) => !ok.has(r.userId)).map((r) => ({ deviceId: r.deviceId, userId: r.userId }));
}

/**
 * The people whose devices make the commits of this group: owners and moderators of the server who still qualify and have a
 * device in it. The role table is the server's own (`Member.role`); a moderator who is not listed on a private channel is not
 * in its group and so is never one of its admins.
 */
export async function groupAdmins(group: GroupFacts, db: Db = prisma): Promise<string[]> {
  if (!group.serverId) return [];
  const roster = await db.e2eeGroupMember.findMany({ where: { groupId: group.id }, select: { userId: true } });
  const ok = await qualifying(db, group, roster.map((r) => r.userId));
  return [...ok].filter(([, role]) => isAdminRole(role)).map(([userId]) => userId);
}

/** The people in a voice room of the server who have a device in this group of the whole server and still qualify for it. */
async function inCall(group: GroupFacts, db: Db & Pick<Prisma.TransactionClient, "voiceParticipant">): Promise<string[]> {
  if (!group.serverId || group.channelId) return [];
  const present = await db.voiceParticipant.findMany({ where: { channel: { serverId: group.serverId } }, select: { userId: true } });
  if (present.length === 0) return [];
  const seated = await db.e2eeGroupMember.findMany({ where: { groupId: group.id, userId: { in: present.map((p) => p.userId) } }, select: { userId: true } });
  return [...(await qualifying(db, group, seated.map((s) => s.userId))).keys()];
}

/**
 * Closes the group of a channel that stopped being private. It takes no commit and no message from then on, and a pending join
 * to it is dropped; the channel is no longer tied to it, so a channel made private again gets a new group and the people it is
 * opened to read none of what the old group held. `closedChannelId` remembers the channel, so deleting it deletes the closed
 * group too. Run in the same transaction as the change of the channel.
 */
export async function closeChannelGroup(db: Db, channelId: string): Promise<void> {
  const group = await db.e2eeGroup.findFirst({ where: { channelId, closedAt: null }, select: { id: true } });
  if (!group) return;
  await db.e2eePendingJoin.deleteMany({ where: { groupId: group.id } });
  await db.e2eeGroup.updateMany({ where: { id: group.id }, data: { closedAt: new Date(), channelId: null, closedChannelId: channelId } });
}

/**
 * The owner's restart of a group of a server or of a private channel that is broken. It is closed as above, so devices keep what
 * they hold and can still fetch what the server holds of it, but it takes no commit and no message, and a new group can be made
 * in its place. Whoever the server has cut off and no commit has taken out yet loses the row here, since no commit will: they
 * fetch nothing from the closed group, now or after joining again. Waiting joins and welcomes are dropped. Answers false for a
 * group that is closed already, and then changes nothing. Run in the transaction that writes the audit entry.
 */
export async function restartGroup(db: Db & Pick<Prisma.TransactionClient, "e2eeWelcome">, group: GroupFacts, now: Date = new Date()): Promise<boolean> {
  const closed = await db.e2eeGroup.updateMany({ where: { id: group.id, closedAt: null }, data: { closedAt: now, restartedAt: now, channelId: null, closedChannelId: group.channelId, unstoredById: null } });
  if (closed.count !== 1) return false;
  // `group` is as it was before the write, so a channel's group is still judged by the channel's list
  const owed = await pendingRemovals(group, db);
  if (owed.length > 0) await db.e2eeGroupMember.deleteMany({ where: { groupId: group.id, deviceId: { in: owed.map((o) => o.deviceId) } } });
  await db.e2eePendingJoin.deleteMany({ where: { groupId: group.id } });
  await db.e2eeWelcome.deleteMany({ where: { groupId: group.id } });
  return true;
}

/**
 * Deletes the groups nobody can reach any more, with their commits and messages: no server, no conversation, nobody's own
 * devices and no device in them. That is what a deleted account leaves (the group of its own devices) and what a conversation
 * leaves when the second of its people is gone. A group of a server or of a channel is not looked for here: the database
 * deletes it with the server or the channel. Run after the delete, in its transaction.
 */
export function deleteUnreachableGroups(db: Pick<Prisma.TransactionClient, "e2eeGroup">) {
  return db.e2eeGroup.deleteMany({ where: { serverId: null, direct: { is: null }, self: { is: null }, members: { none: {} } } });
}

/**
 * Tells the admins of every group of a server that owes a removal that a commit is waiting: `{ type: "e2ee.removal", groupId }`
 * on their own streams, and nothing else (no name, no reason). For the group of the whole server, whose keys its calls use, the
 * people in a voice room who have a device in it are told too, so that a call does not wait for an admin. Call it after the write that changed someone's standing has
 * committed (a kick, a ban, a leave, a role change, a change of a channel's list, an account that went). The device that gets
 * it reads `GET /api/e2ee/groups/[groupId]` and commits what is owed. Nothing polls; a device that was offline asks once when it
 * opens, as it does for everything else.
 */
export async function announceRemovals(
  scope: { serverId: string } | { groupIds: readonly string[] },
  db: Db & Pick<Prisma.TransactionClient, "voiceParticipant"> = prisma,
): Promise<number> {
  // By server: the groups that owe a removal the server can see. By group: the groups a deleted account or a revoked device left
  // (the rows that named its devices went with it, so the server cannot see what is owed and the admin's device compares the tree)
  const named = "groupIds" in scope;
  const groups = await db.e2eeGroup.findMany({
    where: named ? { id: { in: [...scope.groupIds] }, closedAt: null } : { serverId: scope.serverId, closedAt: null },
    select: { id: true, serverId: true, channelId: true },
  });
  let told = 0;
  for (const group of groups) {
    if (!named && (await pendingRemovals(group, db)).length === 0) continue;
    const admins = await groupAdmins(group, db);
    publishToUsers([...admins, ...(await inCall(group, db))], { type: "e2ee.removal", groupId: group.id });
    told += 1;
  }
  return told;
}
