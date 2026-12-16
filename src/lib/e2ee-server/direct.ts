import { prisma } from "@/lib/prisma";
import { mayMessage } from "@/lib/direct";
import { e2eeEnabled } from "./flag";

/**
 * Which direct conversations are end-to-end encrypted. A conversation is encrypted once a group is bound to it
 * (`E2eeDirect`); until then, and for every conversation with plaintext messages already in it, it is a legacy one. The
 * switch gates every call: with `E2EE_ENABLED` unset nothing here reads the database, so the plaintext routes behave as
 * they always did.
 */

/** The group a conversation is bound to, or null (legacy, not yet written in, or the switch is off). */
export async function boundGroupId(conversationId: string): Promise<string | null> {
  if (!e2eeEnabled()) return null;
  const row = await prisma.e2eeDirect.findUnique({ where: { conversationId }, select: { groupId: true } });
  return row?.groupId ?? null;
}

/** The ids of the conversations of these that are encrypted. */
export async function encryptedConversationIds(conversationIds: readonly string[]): Promise<Set<string>> {
  if (!e2eeEnabled() || conversationIds.length === 0) return new Set();
  const rows = await prisma.e2eeDirect.findMany({ where: { conversationId: { in: [...conversationIds] } }, select: { conversationId: true } });
  return new Set(rows.map((r: { conversationId: string }) => r.conversationId));
}

/**
 * Whether a device of `otherUserId` may be added to a group with no server by `userId`: the group is bound to a direct
 * conversation, `userId` is one of its two people and `otherUserId` is the other, and they may still message each other.
 */
export async function mayJoinDirect(groupId: string, userId: string, otherUserId: string): Promise<boolean> {
  const binding = await prisma.e2eeDirect.findUnique({ where: { groupId }, select: { conversationId: true } });
  if (!binding) return false;
  const conversation = await prisma.conversation.findUnique({ where: { id: binding.conversationId }, select: { userOneId: true, userTwoId: true } });
  if (!conversation) return false;
  const pair = [conversation.userOneId, conversation.userTwoId];
  if (!pair.includes(userId) || !pair.includes(otherUserId) || userId === otherUserId) return false;
  return mayMessage(userId, otherUserId);
}

/**
 * For a group bound to a direct conversation: whether this person is one of its two and may still message the other. True for a
 * group that is not bound to one (a server's group, the group of a person's own devices).
 */
export async function mayMessageInGroup(groupId: string, userId: string): Promise<boolean> {
  const binding = await prisma.e2eeDirect.findUnique({ where: { groupId }, select: { conversationId: true } });
  if (!binding) return true;
  const conversation = await prisma.conversation.findUnique({ where: { id: binding.conversationId }, select: { userOneId: true, userTwoId: true } });
  if (!conversation) return false;
  const other = conversation.userOneId === userId ? conversation.userTwoId : conversation.userTwoId === userId ? conversation.userOneId : null;
  return other !== null && (await mayMessage(userId, other));
}

/** The conversations of a person that are bound to a group: `{ conversationId, groupId }`. */
export async function boundConversations(userId: string): Promise<{ conversationId: string; groupId: string }[]> {
  if (!e2eeEnabled()) return [];
  const mine = await prisma.conversation.findMany({ where: { OR: [{ userOneId: userId }, { userTwoId: userId }] }, select: { id: true } });
  if (mine.length === 0) return [];
  return prisma.e2eeDirect.findMany({ where: { conversationId: { in: mine.map((c) => c.id) } }, select: { conversationId: true, groupId: true } });
}
