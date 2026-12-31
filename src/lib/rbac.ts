import { prisma } from "./prisma";
import { MemberRole } from "@prisma/client";
import { canReadChannel } from "./channel-access";
import { findConversationFor } from "./direct";
import { outranks } from "./moderation";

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
 * The moderation ladder: owner over moderator over guest. Every action on a member (kick, ban, timeout) goes through it,
 * so they cannot disagree. The actor acts only on a role strictly below their own (see
 * `outranks` in moderation.ts), never on themselves and never on someone of another server.
 * @returns both memberships when the actor may act on the target, otherwise null
 */
export async function resolveMemberAction(actorId: string, targetMemberId: string, serverId: string) {
  const actor = await getServerMember(actorId, serverId);
  const target = await prisma.member.findUnique({
    where: { id: targetMemberId },
    include: { user: true },
  });

  if (!actor || !target) return null;
  if (target.serverId !== serverId) return null; // Target not in this server

  // Cannot act on yourself
  if (actor.userId === target.userId) return null;

  // Owner is over moderators and guests, a moderator over guests; the owner is over nobody's head and a guest holds none
  if (!outranks(actor.role, target.role)) return null;

  return { actor, target };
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
  return (await resolveMemberAction(actorId, targetMemberId, serverId)) !== null;
}

/**
 * Check if actor can ban target member: the ladder of canKickMember
 */
export async function canBanMember(
  actorId: string,
  targetMemberId: string,
  serverId: string
): Promise<boolean> {
  return (await resolveMemberAction(actorId, targetMemberId, serverId)) !== null;
}

/**
 * Check if actor can time out target member: the ladder of canKickMember
 */
export async function canTimeoutMember(
  actorId: string,
  targetMemberId: string,
  serverId: string
): Promise<boolean> {
  return (await resolveMemberAction(actorId, targetMemberId, serverId)) !== null;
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
 * Check if user can make a channel private or public and choose who reads a private one
 * Rule: Owner and Moderator (the other channel settings stay with the owner)
 */
export async function canManageChannelAccess(userId: string, serverId: string): Promise<boolean> {
  return await canModerate(userId, serverId);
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
 * Whether someone with this role sends sound in a voice channel. The rule of canPost: a guest of a restricted server
 * listens and does not speak. A member an owner or a moderator muted listens too, until it is lifted.
 */
export function canSpeakInCall(role: MemberRole, isRestricted: boolean, voiceMuted: boolean): boolean {
  if (voiceMuted) return false;
  return !(isRestricted && role === MemberRole.GUEST);
}

/**
 * How a person stands to voice in a server, or null when they may not join at all (they are not a member). Every member
 * may join a voice channel and hear it; `canSpeak` says whether they also send sound, and `canSpeakIfUnmuted` whether they
 * would if no moderator had muted them (the one thing a moderator can lift). A member who is timed out is
 * refused by the route (timeoutRefusal), which also says when it ends.
 */
export async function getVoiceAccess(userId: string, serverId: string) {
  const member = await getServerMember(userId, serverId);
  if (!member) return null;
  return {
    member,
    canSpeak: canSpeakInCall(member.role, member.server.isRestricted, member.voiceMuted),
    canSpeakIfUnmuted: canSpeakInCall(member.role, member.server.isRestricted, false),
  };
}

/**
 * Check if actor can mute or move target member in voice: the ladder of canKickMember. An owner mutes and moves
 * moderators and guests, a moderator guests; nobody acts on themselves, an equal role or a higher one.
 * @returns both memberships when the actor may, otherwise null
 */
export async function resolveVoiceAction(actorId: string, targetMemberId: string, serverId: string) {
  return resolveMemberAction(actorId, targetMemberId, serverId);
}

/**
 * The attachment if this person may read it, otherwise null (the route answers 404 for both, so an id tells nothing).
 * The server cannot see which message a file is on, so the rule is who may read the place it was uploaded for, asked again on
 * every request, and from when: the uploader says when the message naming it was stored (`e2eeSentAt`).
 * - until then, only the person who uploaded it;
 * - from then on, in a channel: whoever may read the channel (canReadChannel). A person who joined later gets the bytes and
 *   none of the keys, which are in messages they cannot open;
 * - in a conversation: one of its two participants, which holds after they stop sharing a server.
 * A row that is not marked as ciphertext is its uploader's alone.
 */
export async function getReadableAttachment(userId: string, attachmentId: string) {
  const attachment = await prisma.attachment.findUnique({
    where: { id: attachmentId },
    select: { id: true, size: true, uploaderId: true, conversationId: true, channelId: true, e2ee: true, e2eeSentAt: true },
  });
  if (!attachment) return null;
  if (attachment.uploaderId === userId) return attachment;
  if (!attachment.e2ee || !attachment.e2eeSentAt) return null;
  if (attachment.conversationId) return (await findConversationFor(userId, attachment.conversationId)) ? attachment : null;
  if (attachment.channelId) return (await canReadChannel(userId, attachment.channelId)) ? attachment : null;
  return null;
}

/**
 * A picture this person may read, or null. A picture is a profile picture or a server icon, found by its id; the id
 * says nothing, so someone who may not read it and an id that does not exist get the same answer:
 * - a profile picture: the person's own, and anyone who shares a server with them or has a conversation with them (the
 *   conversation holds after the two stop sharing a server, as the messages in it do);
 * - a server icon: the members of that server.
 * Both ask on every request, so a person who is banned or leaves loses the picture the next time it is fetched.
 */
export async function getReadablePicture(userId: string, pictureId: string) {
  const person = await prisma.user.findUnique({
    where: { avatarId: pictureId },
    select: { id: true, avatarId: true, avatarType: true, avatarSize: true },
  });
  if (person && person.avatarId && person.avatarType && person.avatarSize) {
    const picture = { id: person.avatarId, contentType: person.avatarType, size: person.avatarSize };
    if (person.id === userId) return picture;
    const [server, conversation] = await Promise.all([
      prisma.member.findFirst({
        where: { userId, server: { members: { some: { userId: person.id } } } },
        select: { id: true },
      }),
      prisma.conversation.findFirst({
        where: {
          OR: [
            { userOneId: userId, userTwoId: person.id },
            { userOneId: person.id, userTwoId: userId },
          ],
        },
        select: { id: true },
      }),
    ]);
    return server || conversation ? picture : null;
  }

  const server = await prisma.server.findUnique({
    where: { iconId: pictureId },
    select: { id: true, iconId: true, iconType: true, iconSize: true },
  });
  if (server && server.iconId && server.iconType && server.iconSize) {
    return (await getServerMember(userId, server.id)) ? { id: server.iconId, contentType: server.iconType, size: server.iconSize } : null;
  }
  return null;
}
