import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PUBLIC_USER_SELECT, toPublicUser, type PublicUser } from "@/lib/public-user";
import { excerpt } from "@/lib/reply";
import { isBlockedEitherWay } from "@/lib/blocks";
import { ATTACHMENT_SELECT, toAttachmentWire } from "@/lib/attachments";
import type { DirectMessageWire } from "@/lib/realtime/direct";
import { boundConversations } from "@/lib/e2ee-server/direct";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";

/**
 * Direct messages: the rules and the shapes shared by the routes under /api/conversations, the user stream and the
 * pages. A conversation holds exactly two people, stored as an ordered pair; who may open one, who may send in one and
 * who may read one are decided here and nowhere else.
 */

/** The pair in the order it is stored: the smaller id first. The database holds the same rule as a CHECK. */
export function orderPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/** The two people of a conversation, with the side of a deleted account as null. */
export interface Participants {
  userOneId: string | null;
  userTwoId: string | null;
}

/** The id of the other person in a conversation, or null when their account is gone. */
export function otherParticipantId(conversation: Participants, userId: string): string | null {
  return conversation.userOneId === userId ? conversation.userTwoId : conversation.userOneId;
}

/** Whether two people belong to at least one server together. A step of mayMessage. */
export async function sharesServer(userId: string, otherId: string): Promise<boolean> {
  if (userId === otherId) return false;
  const shared = await prisma.member.findFirst({
    where: { userId, server: { members: { some: { userId: otherId } } } },
    select: { id: true },
  });
  return shared !== null;
}

/**
 * Whether one person may open a conversation with another and send in it: they share a server and neither has blocked
 * the other. This is the whole rule for opening and for sending; reading an existing conversation needs neither. The
 * answer is the same whoever of the two blocked, so a route that refuses with it tells the blocked person nothing.
 */
export async function mayMessage(userId: string, otherId: string): Promise<boolean> {
  if (!(await sharesServer(userId, otherId))) return false;
  return !(await isBlockedEitherWay(userId, otherId));
}

/**
 * The conversation if this person is one of its two participants, otherwise null. A conversation someone else holds
 * and one that does not exist look the same (the routes answer 404 for both), so an id reveals nothing.
 */
export async function findConversationFor(userId: string, conversationId: string) {
  return prisma.conversation.findFirst({
    where: { id: conversationId, OR: [{ userOneId: userId }, { userTwoId: userId }] },
    select: { id: true, userOneId: true, userTwoId: true, createdAt: true },
  });
}

/** What to load with a direct message so it can be sent to a client. */
export const directMessageWithAuthor = {
  author: { select: PUBLIC_USER_SELECT },
  attachments: { select: ATTACHMENT_SELECT, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.DirectMessageInclude;

export type DirectMessageWithAuthor = Prisma.DirectMessageGetPayload<{ include: typeof directMessageWithAuthor }>;

/** A direct message on the wire: the public shape of its author (an id and a name, never an email address). */
export function toDirectMessageWire(message: Omit<DirectMessageWithAuthor, "attachments"> & Partial<Pick<DirectMessageWithAuthor, "attachments">>): DirectMessageWire {
  return {
    id: message.id,
    clientId: message.clientId,
    content: message.content,
    status: "SENT",
    sentAt: message.sentAt.toISOString(),
    sequence: message.sequence,
    conversationId: message.conversationId,
    createdAt: message.createdAt.toISOString(),
    editedAt: message.editedAt ? message.editedAt.toISOString() : null,
    author: message.author ? toPublicUser(message.author) : null,
    attachments: (message.attachments ?? []).map(toAttachmentWire),
  };
}

/** The messages of a conversation before one message in its order: sent time, then sequence, then id. */
export function olderThan(at: { sentAt: Date; sequence: number; id: string }): Prisma.DirectMessageWhereInput {
  return {
    OR: [
      { sentAt: { lt: at.sentAt } },
      { sentAt: at.sentAt, sequence: { lt: at.sequence } },
      { sentAt: at.sentAt, sequence: at.sequence, id: { lt: at.id } },
    ],
  };
}

/** One row of the list of conversations. */
export interface ConversationSummary {
  id: string;
  /** The other person in the public shape; null when their account is gone (the list shows "Deleted user"). */
  other: PublicUser | null;
  /** The newest message: the start of its text, when it was sent and who wrote it. Null for a conversation with none. */
  last: { excerpt: string; sentAt: string; authorId: string | null } | null;
  /** How many messages from the other person the viewer has not read. */
  unread: number;
  /**
   * End-to-end encryption (E2EE_ENABLED): the group the conversation's new messages are in, or null. When it is set the
   * server holds no text of those messages, so `last` and `unread` speak only of the plaintext ones that came before.
   */
  e2eeGroupId?: string | null;
  /** A conversation that holds plaintext messages while the switch is on: shown labelled "not end-to-end encrypted" until the cutover. */
  legacy?: boolean;
}

/** How many unread messages a person has in each of their conversations; a conversation with none is absent. */
export async function unreadByConversation(userId: string): Promise<Map<string, number>> {
  const conversations = await prisma.conversation.findMany({
    where: { OR: [{ userOneId: userId }, { userTwoId: userId }] },
    select: { id: true, reads: { where: { userId }, select: { lastReadAt: true } } },
  });
  const result = new Map<string, number>();
  if (conversations.length === 0) return result;

  const counts = await prisma.directMessage.groupBy({
    by: ["conversationId"],
    where: {
      OR: conversations.map((conversation) => {
        const lastReadAt = conversation.reads[0]?.lastReadAt;
        return {
          conversationId: conversation.id,
          ...(lastReadAt && { createdAt: { gt: lastReadAt } }),
          // Their own messages are never unread. A message whose author is gone (authorId null) is someone else's.
          AND: [{ OR: [{ authorId: null }, { authorId: { not: userId } }] }],
        };
      }),
    },
    _count: { _all: true },
  });
  for (const row of counts) result.set(row.conversationId, row._count._all);
  return result;
}

/** The total of unread direct messages, for the header. */
export async function unreadTotal(userId: string): Promise<number> {
  let total = 0;
  for (const count of (await unreadByConversation(userId)).values()) total += count;
  return total;
}

/**
 * The person's conversations that hold at least one message, newest message first. A conversation opened from a
 * member list and never written in is not listed until someone writes.
 */
export async function listConversations(userId: string): Promise<ConversationSummary[]> {
  const bound = await boundConversations(userId);
  const groupOf = new Map(bound.map((b) => [b.conversationId, b.groupId]));
  const [conversations, unread] = await Promise.all([
    prisma.conversation.findMany({
      where: {
        OR: [{ userOneId: userId }, { userTwoId: userId }],
        // An encrypted conversation is listed from the first message: the server cannot see whether it holds one
        ...(bound.length > 0 ? { AND: [{ OR: [{ messages: { some: {} } }, { id: { in: bound.map((b) => b.conversationId) } }] }] } : { messages: { some: {} } }),
      },
      select: {
        id: true,
        userOneId: true,
        userTwoId: true,
        userOne: { select: PUBLIC_USER_SELECT },
        userTwo: { select: PUBLIC_USER_SELECT },
        messages: {
          orderBy: [{ sentAt: "desc" }, { sequence: "desc" }, { id: "desc" }],
          take: 1,
          select: { content: true, sentAt: true, authorId: true },
        },
      },
    }),
    unreadByConversation(userId),
  ]);

  const rows = conversations.map((conversation): ConversationSummary => {
    const other = conversation.userOneId === userId ? conversation.userTwo : conversation.userOne;
    const last = conversation.messages[0] ?? null;
    return {
      id: conversation.id,
      other: other ? toPublicUser(other) : null,
      last: last ? { excerpt: excerpt(last.content), sentAt: last.sentAt.toISOString(), authorId: last.authorId } : null,
      unread: unread.get(conversation.id) ?? 0,
      // Present only while the switch is on, so the answer is what it always was until then
      ...(e2eeEnabled() ? { e2eeGroupId: groupOf.get(conversation.id) ?? null, legacy: last !== null } : {}),
    };
  });
  return rows.sort((a, b) => (b.last?.sentAt ?? "").localeCompare(a.last?.sentAt ?? ""));
}
