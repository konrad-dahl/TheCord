import { channelAudience } from "@/lib/channel-access";
import type { MemberRole } from "@prisma/client";
import { prisma } from "./prisma";
import { publish, type RealtimeVoiceParticipant } from "./realtime/bus";
import { readVoiceConfig } from "./voice/config";
import { voiceE2eeEnabled } from "./voice/e2ee-flag";
import { deleteRoom, participantDevice, removeParticipant } from "./voice/livekit";
import { clearSpeaking } from "./voice/speaking";

/**
 * What the voice routes share: how a row is sent to the clients, the list of a server, and the clean-up that follows a
 * member leaving a server or a voice channel going away. The clean-up runs after the write that caused it has
 * committed and never fails it: what it cannot do is logged, and the webhook (POST /api/voice/webhook) is the safety
 * net that removes a person whose connection ended.
 */

interface VoiceRow {
  userId: string;
  channelId: string;
  muted: boolean;
  deafened: boolean;
  joinedAt: Date;
}

/** A person in a voice channel as the clients see it. The role and the moderator's mute are the person's membership's. */
export function toVoiceWire(row: VoiceRow, member: { id: string; role: MemberRole; voiceMuted: boolean }): RealtimeVoiceParticipant {
  return {
    userId: row.userId,
    channelId: row.channelId,
    memberId: member.id,
    role: member.role,
    muted: row.muted,
    deafened: row.deafened,
    serverMuted: member.voiceMuted,
    joinedAt: row.joinedAt.toISOString(),
  };
}

/** Everyone who is in a voice channel of this server, in the order they came in. */
export async function listVoice(serverId: string): Promise<RealtimeVoiceParticipant[]> {
  const rows = await prisma.voiceParticipant.findMany({
    where: { channel: { serverId } },
    include: { user: { select: { memberships: { where: { serverId }, select: { id: true, role: true, voiceMuted: true } } } } },
    orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
  });
  // A row whose person has no membership here any more (they left a moment ago) is left out
  return rows.flatMap((row) => {
    const member = row.user.memberships[0];
    return member ? [toVoiceWire(row, member)] : [];
  });
}

function logged(what: string) {
  return (error: unknown) => console.error(`${what}:`, error);
}

/**
 * Take people out of the voice channels of a server: they were kicked, banned or timed out. Their rows go, the clients
 * are told, and the media server drops their connection. A token they already hold is good for ten minutes at most
 * (JOIN_TOKEN_TTL_SECONDS), and the join route refuses them again.
 */
export async function dropVoice(serverId: string, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  try {
    const rows = await prisma.voiceParticipant.findMany({
      where: { userId: { in: userIds }, channel: { serverId } },
      select: { userId: true, channelId: true },
    });
    if (rows.length === 0) return;
    await prisma.voiceParticipant.deleteMany({ where: { userId: { in: rows.map((row) => row.userId) } } });

    const config = readVoiceConfig();
    for (const row of rows) {
      clearSpeaking(row.userId);
      publish(serverId, { type: "voice.left", channelId: row.channelId, userId: row.userId, audience: await channelAudience(row.channelId) });
      if (config) await removeParticipant(config, row.channelId, row.userId).catch(logged("Removing a person from a voice room failed"));
    }
  } catch (error) {
    logged("Taking people out of voice failed")(error);
  }
}

/**
 * Ends the encrypted call a device is in: it was revoked. Its key is good until an owner's or a moderator's device has taken it
 * out of the group, so until then the connection is what it must not have. The media server knows which device the person is
 * in the room with; when it does not say, the call is ended whichever it is. A call that is not encrypted names no device.
 */
export async function dropVoiceOfDevice(userId: string, deviceId: string): Promise<void> {
  if (!voiceE2eeEnabled()) return;
  try {
    const row = await prisma.voiceParticipant.findUnique({ where: { userId }, select: { channelId: true, channel: { select: { serverId: true } } } });
    const config = readVoiceConfig();
    if (!row || !config) return;
    const connected = await participantDevice(config, row.channelId, userId).catch(() => deviceId);
    if (connected === deviceId) await dropVoice(row.channel.serverId, [userId]);
  } catch (error) {
    logged("Ending the call of a revoked device failed")(error);
  }
}

/** Disconnect one person from one room on the media server (their account is gone). Their row went with it. */
export async function hangUp(channelId: string, userId: string): Promise<void> {
  clearSpeaking(userId);
  const config = readVoiceConfig();
  if (!config) return;
  await removeParticipant(config, channelId, userId).catch(logged("Removing a person from a voice room failed"));
}

/** Close rooms on the media server and disconnect everyone in them: their voice channels were deleted. */
export async function closeRooms(channelIds: string[]): Promise<void> {
  const config = readVoiceConfig();
  if (!config) return;
  for (const channelId of channelIds) {
    await deleteRoom(config, channelId).catch(logged("Closing a voice room failed"));
  }
}

/**
 * Who is in a voice room that is about to go with an account: the person's own place, and everyone in a room of a server
 * they own. Read before the delete, because the rows go with it, and handed to hangUp after. It is clean-up: a failure
 * here must never stand in the way of an account being erased, so it is logged and answers nothing.
 */
export async function voiceConnectionsOfAccount(userId: string): Promise<{ userId: string; channelId: string }[]> {
  try {
    return await prisma.voiceParticipant.findMany({
      where: { OR: [{ userId }, { channel: { server: { ownerId: userId } } }] },
      select: { userId: true, channelId: true },
    });
  } catch (error) {
    logged("Reading who is in voice failed")(error);
    return [];
  }
}

/** The voice channels of a server, read before the server is deleted so their rooms can be closed after. */
export async function voiceChannelIdsOf(serverId: string): Promise<string[]> {
  try {
    const channels = await prisma.channel.findMany({ where: { serverId, kind: "VOICE" }, select: { id: true } });
    return channels.map((channel) => channel.id);
  } catch (error) {
    logged("Reading the voice channels failed")(error);
    return [];
  }
}
