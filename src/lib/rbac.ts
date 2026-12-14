import { prisma } from "./prisma";
import { MemberRole } from "@prisma/client";
import { ATTACHMENT_SELECT } from "./attachments";
import { findConversationFor } from "./direct";

/**
 * Get member record with role for a user in a server
 * @returns Member object or null if not a member
 */
export async function getServerMember(userId: string, serverId: string) {
  return await prisma.member.findFirst({
    where: {
      userId,
      serverId,
    },
    include: {
      server: true,
      user: true,
    },
  });
}

/**
 * Check if user is server owner
 */
export async function isServerOwner(userId: string, serverId: string): Promise<boolean> {
  const server = await prisma.server.findUnique({
    where: { id: serverId },
    select: { ownerId: true },
  });
  return server?.ownerId === userId;
}

/**
 * Check if user has at least MODERATOR role
 */
export async function canModerate(userId: string, serverId: string): Promise<boolean> {
  const member = await getServerMember(userId, serverId);
  if (!member) return false;
  return member.role === MemberRole.OWNER || member.role === MemberRole.MODERATOR;
}

/**
 * Check if user can post in server (respects isRestricted flag)
 */
export async function canPost(userId: string, serverId: string): Promise<boolean> {
  const member = await getServerMember(userId, serverId);
  if (!member) return false;

  const server = await prisma.server.findUnique({
    where: { id: serverId },
    select: { isRestricted: true },
  });

  if (!server) return false;

  if (server.isRestricted && member.role === MemberRole.GUEST) {
    return false;
  }

  return true;
}

/**
 * Check if actor can kick target member
 * Rules:
 * - Owner can kick anyone except themselves
 * - Moderator can kick guests
 * - Guests cannot kick anyone
 */
export async function canKickMember(
  actorId: string,
  targetMemberId: string,
  serverId: string
): Promise<boolean> {
  const actor = await getServerMember(actorId, serverId);
  const target = await prisma.member.findUnique({
    where: { id: targetMemberId },
    include: { user: true },
  });

  if (!actor || !target) return false;
  if (target.serverId !== serverId) return false; // Target not in this server

  // Cannot kick yourself
  if (actor.userId === target.userId) return false;

  // Owner cannot be kicked
  if (target.role === MemberRole.OWNER) return false;

  // Owner can kick moderators and guests
  if (actor.role === MemberRole.OWNER) {
    return target.role === MemberRole.MODERATOR || target.role === MemberRole.GUEST;
  }

  // Moderator can only kick guests
  if (actor.role === MemberRole.MODERATOR) {
    return target.role === MemberRole.GUEST;
  }

  // Guests cannot kick anyone
  return false;
}

/**
 * Check if actor can delete target message
 * Rules:
 * - Anyone can delete their own messages
 * - Owner/Mod can delete guest messages
 * - Owner/Mod can delete moderator messages
 * - Only Owner can delete owner messages
 * When channelId is given, the message has to be in that channel too.
 */
export async function canDeleteMessage(
  actorId: string,
  messageId: string,
  serverId: string,
  channelId?: string
): Promise<boolean> {
  const actor = await getServerMember(actorId, serverId);
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    include: {
      member: {
        include: { user: true },
      },
    },
  });

  if (!actor || !message) return false;
  if (message.serverId !== serverId) return false; // Message not in this server
  if (channelId !== undefined && message.channelId !== channelId) return false; // Message not in this channel
  if (!message.member) return false; // Deleted user messages cannot be deleted

  // Rule 1: Anyone can delete their own messages
  if (message.member.userId === actorId) return true;

  // Rule 2: Owner/Mod can delete guest messages
  if (
    message.member.role === MemberRole.GUEST &&
    (actor.role === MemberRole.OWNER || actor.role === MemberRole.MODERATOR)
  ) {
    return true;
  }

  // Rule 3: Owner/Mod can delete moderator messages
  if (
    message.member.role === MemberRole.MODERATOR &&
    (actor.role === MemberRole.OWNER || actor.role === MemberRole.MODERATOR)
  ) {
    return true;
  }

  // Rule 4: Only Owner can delete owner messages (except their own, handled in Rule 1)
  if (message.member.role === MemberRole.OWNER && actor.role === MemberRole.OWNER) {
    return true;
  }

  return false;
}

/**
 * Whether a role may see and share the server's invite code
 * Rule: Owner and Moderator only
 */
export function roleCanShareInvite(role: MemberRole): boolean {
  return role === MemberRole.OWNER || role === MemberRole.MODERATOR;
}

/**
 * Check if user can see and share the server's invite code
 * Rule: Owner and Moderator only
 */
export async function canGenerateInvite(userId: string, serverId: string): Promise<boolean> {
  return await canModerate(userId, serverId);
}

/**
 * Check if user can edit server settings
 * Rule: Owner only
 */
export async function canEditServer(userId: string, serverId: string): Promise<boolean> {
  return await isServerOwner(userId, serverId);
}

/**
 * Check if user can delete server
 * Rule: Owner only
 */
export async function canDeleteServer(userId: string, serverId: string): Promise<boolean> {
  return await isServerOwner(userId, serverId);
}

/**
 * Check if user can create a channel
 * Rule: Owner only
 */
export async function canCreateChannel(userId: string, serverId: string): Promise<boolean> {
  return await isServerOwner(userId, serverId);
}

/**
 * Check if user can rename a channel
 * Rule: Owner only
 */
export async function canRenameChannel(userId: string, serverId: string): Promise<boolean> {
  return await isServerOwner(userId, serverId);
}

/**
 * Check if user can change the order of the channels
 * Rule: Owner only
 */
export async function canReorderChannels(userId: string, serverId: string): Promise<boolean> {
  return await isServerOwner(userId, serverId);
}

/**
 * Check if user can delete a channel
 * Rules:
 * - Owner only
 * - The channel has to belong to the server
 * - Never the last channel of a server: a server always keeps one
 */
export async function canDeleteChannel(
  userId: string,
  channelId: string,
  serverId: string
): Promise<boolean> {
  if (!(await isServerOwner(userId, serverId))) return false;

  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { serverId: true },
  });
  if (!channel || channel.serverId !== serverId) return false;

  const channelCount = await prisma.channel.count({ where: { serverId } });
  return channelCount > 1;
}

/**
 * The attachment if this person may read it, otherwise null (the route answers 404 for both, so an id tells nothing).
 * The rule is the rule for reading the message the file is on, asked again on every request:
 * - on a channel message: a member of the channel's server (every member reads every channel);
 * - on a direct message: one of the conversation's two participants, which holds after they stop sharing a server;
 * - on no message yet (a file waiting in a composer): only the person who uploaded it.
 */
export async function getReadableAttachment(userId: string, attachmentId: string) {
  const attachment = await prisma.attachment.findUnique({
    where: { id: attachmentId },
    select: {
      ...ATTACHMENT_SELECT,
      uploaderId: true,
      conversationId: true,
      messageId: true,
      directMessageId: true,
      channel: { select: { serverId: true } },
    },
  });
  if (!attachment) return null;

  if (!attachment.messageId && !attachment.directMessageId) {
    return attachment.uploaderId === userId ? attachment : null;
  }
  if (attachment.messageId && attachment.channel) {
    return (await getServerMember(userId, attachment.channel.serverId)) ? attachment : null;
  }
  if (attachment.directMessageId && attachment.conversationId) {
    return (await findConversationFor(userId, attachment.conversationId)) ? attachment : null;
  }
  return null;
}
