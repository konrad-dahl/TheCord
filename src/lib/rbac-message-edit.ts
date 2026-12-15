import { prisma } from "./prisma";

/**
 * Check if user can edit a message
 * Rule: Only the message author can edit their own message
 * When channelId is given, the message has to be in that channel too.
 */
export async function canEditMessage(
  userId: string,
  messageId: string,
  serverId: string,
  channelId?: string
): Promise<boolean> {
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    include: {
      member: {
        include: { user: true },
      },
    },
  });

  if (!message) return false;
  if (message.serverId !== serverId) return false;
  if (channelId !== undefined && message.channelId !== channelId) return false;
  // The author is the account on the message, which a kick or a ban leaves; a deleted account leaves none
  const authorUserId = message.authorUserId ?? message.member?.userId ?? null;
  if (!authorUserId) return false; // Deleted user cannot edit

  // Only author can edit their own message
  return authorUserId === userId;
}
