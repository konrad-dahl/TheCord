import { prisma } from "@/lib/prisma";
import { roleCanModerate } from "@/lib/moderation";
import { publishToUsers, type DirectEvent } from "@/lib/realtime/direct";
import type { MemberRole } from "@prisma/client";

/**
 * How many people wait to be let into a server (src/lib/invites.ts), for those who can let them in: its owner and its moderators. The server
 * list, the rail and the server's page show the count and lead to where the people are approved. A refused request is not counted, and nobody
 * else is told the number.
 */

/** The number for each of a person's servers where they may let people in, 0 included; the other servers are left out. */
export async function waitingCounts(memberships: readonly { serverId: string; role: MemberRole }[]): Promise<Record<string, number>> {
  const mine = memberships.filter((m) => roleCanModerate(m.role)).map((m) => m.serverId);
  if (mine.length === 0) return {};
  const rows = await prisma.joinRequest.groupBy({ by: ["serverId"], where: { serverId: { in: mine }, status: "PENDING" }, _count: { _all: true } });
  const counts = new Map(rows.map((row) => [row.serverId, row._count._all]));
  return Object.fromEntries(mine.map((id) => [id, counts.get(id) ?? 0]));
}

/** What a stream that opens is told first, so a page that was away has the numbers of now. */
export async function waitingEvents(userId: string): Promise<DirectEvent[]> {
  const memberships = await prisma.member.findMany({ where: { userId }, select: { serverId: true, role: true } });
  return Object.entries(await waitingCounts(memberships)).map(([serverId, waiting]) => ({ type: "join.waiting", serverId, waiting }));
}

/**
 * Tells the owner and the moderators of a server how many wait now: after somebody asked to join, and after a request was decided. The write
 * has committed whatever happens here, so a failure is logged and the count is right again when the page is loaded or its stream reconnects.
 */
export async function announceWaiting(serverId: string): Promise<void> {
  try {
    const [staff, waiting] = await Promise.all([
      prisma.member.findMany({ where: { serverId, role: { in: ["OWNER", "MODERATOR"] } }, select: { userId: true } }),
      prisma.joinRequest.count({ where: { serverId, status: "PENDING" } }),
    ]);
    publishToUsers(staff.map((m) => m.userId), { type: "join.waiting", serverId, waiting });
  } catch (error) {
    console.error("Failed to tell who can let people in that somebody waits:", error);
  }
}
