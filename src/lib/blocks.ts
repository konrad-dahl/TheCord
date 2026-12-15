import { prisma } from "@/lib/prisma";
import { PUBLIC_USER_SELECT, toPublicUser, type PublicUser } from "@/lib/public-user";

/**
 * Blocking. One row says that a person (the blocker) does not want to hear from another (the blocked). For direct
 * messages it works both ways: neither of the two can open a conversation with the other or send in one. For everything
 * else it is the blocker's own view: the blocked person's messages are hidden behind a placeholder the blocker can open.
 * Nothing the blocked person reads says they are blocked.
 */

/** Whether either of the two has blocked the other. */
export async function isBlockedEitherWay(a: string, b: string): Promise<boolean> {
  const row = await prisma.userBlock.findFirst({
    where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
    select: { id: true },
  });
  return row !== null;
}

/** Whether this person has blocked the other. The other direction is not theirs to know. */
export async function hasBlocked(blockerId: string, blockedId: string): Promise<boolean> {
  const row = await prisma.userBlock.findFirst({ where: { blockerId, blockedId }, select: { id: true } });
  return row !== null;
}

/** The ids of the people this person has blocked: what the pages hand to the browser to hide their messages. */
export async function blockedIdsOf(userId: string): Promise<string[]> {
  const rows = await prisma.userBlock.findMany({ where: { blockerId: userId }, select: { blockedId: true } });
  return rows.map((row) => row.blockedId);
}

/** One row of the list in Settings. */
export interface BlockedPerson {
  user: PublicUser;
  blockedAt: string;
}

/** The people this person has blocked, the newest block first. */
export async function listBlocked(userId: string): Promise<BlockedPerson[]> {
  const rows = await prisma.userBlock.findMany({
    where: { blockerId: userId },
    select: { createdAt: true, blocked: { select: PUBLIC_USER_SELECT } },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((row) => ({ user: toPublicUser(row.blocked), blockedAt: row.createdAt.toISOString() }));
}
