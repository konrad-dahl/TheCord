import { prisma } from "@/lib/prisma";
import { roleCanModerate } from "@/lib/moderation";
import type { DirectEvent } from "@/lib/realtime/direct";
import { e2eeEnabled } from "./flag";

/**
 * What an owner's or a moderator's page missed while it was closed: the servers' groups where a device waits whose person has another
 * device in it already. A request is announced once (`e2ee.join.requested`), so a page that opens later is told it again as its stream
 * opens, and lets the device in from wherever it is (`RemovalWatch`). Somebody with no device in the group is left out: they wait for a
 * decision, which is made on the server's own page, and no other page has anything to do for them.
 */
export async function missedJoins(userId: string): Promise<DirectEvent[]> {
  if (!e2eeEnabled()) return [];
  const memberships = await prisma.member.findMany({ where: { userId }, select: { serverId: true, role: true } });
  const mine = memberships.filter((m) => roleCanModerate(m.role)).map((m) => m.serverId);
  if (mine.length === 0) return [];
  const groups = await prisma.e2eeGroup.findMany({ where: { serverId: { in: mine }, channelId: null, closedAt: null }, select: { id: true } });
  if (groups.length === 0) return [];
  const waiting = await prisma.e2eePendingJoin.findMany({ where: { groupId: { in: groups.map((g) => g.id) } }, select: { groupId: true, userId: true } });
  if (waiting.length === 0) return [];
  const inside = await prisma.e2eeGroupMember.findMany({
    where: { groupId: { in: [...new Set(waiting.map((w) => w.groupId))] }, userId: { in: [...new Set([userId, ...waiting.map((w) => w.userId)])] } },
    select: { groupId: true, userId: true },
  });
  const seated = new Set(inside.map((m) => `${m.groupId} ${m.userId}`));
  const owed = new Set(waiting.filter((w) => seated.has(`${w.groupId} ${userId}`) && seated.has(`${w.groupId} ${w.userId}`)).map((w) => w.groupId));
  return [...owed].map((groupId) => ({ type: "e2ee.join.requested", groupId }));
}
