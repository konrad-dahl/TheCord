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

/** The ids among these that the viewer has blocked. One query for the page, and none when there is nobody to ask about. */
export async function blockedAmong(viewerId: string, ids: readonly (string | null | undefined)[]): Promise<Set<string>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== viewerId))];
  if (wanted.length === 0) return new Set();
  const rows = await prisma.userBlock.findMany({ where: { blockerId: viewerId, blockedId: { in: wanted } }, select: { blockedId: true } });
  return new Set(rows.map((row) => row.blockedId));
}

/** What a message needs for the marks: its author, and the author of the message it quotes. */
interface Markable {
  author: { id: string } | null;
  replyTo?: { author: { id: string } | null; authorBlocked?: true } | null;
}

/**
 * Marks the messages of a page the blocker reads: `authorBlocked: true` on a message whose author the viewer has blocked,
 * and on the quote of a reply whose original they wrote. The text stays on the message so the viewer can open it; the
 * mark is what the page hides it behind. A message of anyone else has no mark at all (the key is absent, not false), so a
 * page of messages says nothing about people the viewer has not blocked, and what a blocked person reads is never marked:
 * the marks are made from the viewer's own blocks only. Live events go to every reader of a server alike and carry none;
 * the viewer's ids from GET /api/blocks cover those.
 */
export async function markBlockedAuthors<T extends Markable>(viewerId: string, messages: readonly T[]): Promise<(T & { authorBlocked?: true })[]> {
  const blocked = await blockedAmong(viewerId, messages.flatMap((message) => [message.author?.id, message.replyTo?.author?.id]));
  if (blocked.size === 0) return [...messages];
  return messages.map((message) => {
    const quote = message.replyTo;
    const marked: T & { authorBlocked?: true } = {
      ...message,
      ...(quote && quote.author && blocked.has(quote.author.id) && { replyTo: { ...quote, authorBlocked: true as const } }),
    };
    if (message.author && blocked.has(message.author.id)) marked.authorBlocked = true;
    return marked;
  });
}
