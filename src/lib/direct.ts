import { prisma } from "@/lib/prisma";
import { PUBLIC_USER_SELECT, toPublicUser, type PublicUser } from "@/lib/public-user";
import { isBlockedEitherWay } from "@/lib/blocks";
import { boundConversations } from "@/lib/e2ee-server/direct";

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

/** One row of the list of conversations. */
export interface ConversationSummary {
  id: string;
  /** The other person in the public shape; null when their account is gone (the list shows "Deleted user"). */
  other: PublicUser | null;
  /** The newest message as the person's device opened it: the start of its text, when it was sent and who wrote it. The server sends null: it cannot read one. */
  last: { excerpt: string; sentAt: string; authorId: string | null } | null;
  /** How many messages from the other person the viewer has not read, as their device counts them. The server sends 0. */
  unread: number;
  /** The encrypted group the conversation's messages are in. */
  e2eeGroupId: string;
}

/**
 * The person's conversations that have an encrypted group, the newest first. The server cannot see whether one holds a message, so
 * each is listed from the moment its group is made; a conversation opened from a member list and never written in has none and is
 * not listed. The page puts them in the order of the messages its device has opened.
 */
export async function listConversations(userId: string): Promise<ConversationSummary[]> {
  const groupOf = new Map((await boundConversations(userId)).map((b) => [b.conversationId, b.groupId]));
  if (groupOf.size === 0) return [];
  const conversations = await prisma.conversation.findMany({
    where: { id: { in: [...groupOf.keys()] }, OR: [{ userOneId: userId }, { userTwoId: userId }] },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: { id: true, userOneId: true, userOne: { select: PUBLIC_USER_SELECT }, userTwo: { select: PUBLIC_USER_SELECT } },
  });
  return conversations.map((conversation) => {
    const other = conversation.userOneId === userId ? conversation.userTwo : conversation.userOne;
    return { id: conversation.id, other: other ? toPublicUser(other) : null, last: null, unread: 0, e2eeGroupId: groupOf.get(conversation.id)! };
  });
}
