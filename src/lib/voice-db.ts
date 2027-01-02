import { channelAudience } from "@/lib/channel-access";
import type { MemberRole } from "@prisma/client";
import { prisma } from "./prisma";
import { publish, type RealtimeVoiceParticipant } from "./realtime/bus";
import { readVoiceConfig, type VoiceConfig } from "./voice/config";
import { connectionOf, connectionsIn, deleteRoom, openRooms, removeParticipant } from "./voice/livekit";

/**
 * What the voice routes share: how a row is sent to the clients, the list of a server, and the clean-up that follows a
 * member leaving a server or a voice channel going away. The clean-up runs after the write that caused it has
 * committed and never fails it: what it cannot do is logged, and the webhook (POST /api/voice/webhook) and the
 * look of src/lib/voice-watch.ts are the safety net that removes a person whose connection ended.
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

/** When each person last left a call themselves. It is this process's memory alone, for as long as a device may still be trying to come back. */
const leaves = ((globalThis as unknown as { thecordVoiceLeaves?: Map<string, number> }).thecordVoiceLeaves ??= new Map());
const LEAVES_KEPT_MS = 60 * 60 * 1000;

export function noteLeave(userId: string): void {
  const now = Date.now();
  for (const [who, at] of leaves) if (now - at > LEAVES_KEPT_MS) leaves.delete(who);
  leaves.set(userId, now);
}

/** Whether the person has left a call since they were given this place: then none of their devices goes back in by itself. */
export function hasLeftSince(userId: string, since: string | undefined): boolean {
  const at = leaves.get(userId);
  return at !== undefined && (!since || at >= Date.parse(since));
}

function logged(what: string) {
  return (error: unknown) => console.error(`${what}:`, error);
}

/**
 * Take people out of the voice channels of a server: they were kicked, banned or timed out. Their rows go, the clients
 * are told, and the media server drops their connection. A token they already hold is good for a minute at most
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
      publish(serverId, { type: "voice.left", channelId: row.channelId, userId: row.userId, audience: await channelAudience(row.channelId) });
      if (config) await removeParticipant(config, row.channelId, row.userId).catch(logged("Removing a person from a voice room failed"));
    }
  } catch (error) {
    logged("Taking people out of voice failed")(error);
  }
}

/**
 * Takes one person off the list of a call once their connection to it has ended. Only the exact row that was judged goes, by room and
 * joinedAt too: a join or a move that landed meanwhile wrote a new one, which stays. `ended` is the connection that is over, when it
 * is known: the media server may still have it for a moment.
 */
export async function takeOutOfVoice(
  config: VoiceConfig,
  row: { id: string; userId: string; channelId: string; joinedAt: Date; channel: { serverId: string } },
  ended: string | null = null,
): Promise<void> {
  const { id, userId, channelId, joinedAt } = row;
  const { count } = await prisma.voiceParticipant.deleteMany({ where: { id, channelId, joinedAt } });
  // Somebody else took it out first, the other version of the app during a release included, and has told the clients
  if (count === 0) return;
  publish(row.channel.serverId, { type: "voice.left", channelId, userId, audience: await channelAudience(channelId) });
  // Whoever connected between the question and the delete is not on the list any more, and must not be in the call either, unless
  // they have joined again since: that row is written before its token is given out
  const now = await connectionOf(config, channelId, userId);
  if (!now || now.connection === ended) return;
  const listed = await prisma.voiceParticipant.findFirst({ where: { userId, channelId }, select: { id: true } });
  if (!listed) await removeParticipant(config, channelId, userId);
}

/**
 * Ends the call a device is in: it was revoked. Its key is good until an owner's or a moderator's device has taken it
 * out of the group, so until then the connection is what it must not have. The media server knows which device the person is
 * in the room with; when it does not say, the call is ended whichever it is.
 */
export async function dropVoiceOfDevice(userId: string, deviceId: string): Promise<void> {
  try {
    const row = await prisma.voiceParticipant.findUnique({ where: { userId }, select: { channelId: true, channel: { select: { serverId: true } } } });
    const config = readVoiceConfig();
    if (!row || !config) return;
    const connected = await connectionOf(config, row.channelId, userId).then((connection) => connection?.deviceId, () => deviceId);
    if (connected === deviceId) await dropVoice(row.channel.serverId, [userId]);
  } catch (error) {
    logged("Ending the call of a revoked device failed")(error);
  }
}

/** Disconnect one person from one room on the media server (their account is gone). Their row went with it. */
export async function hangUp(channelId: string, userId: string): Promise<void> {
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
 * Ends every connection to this app's rooms that names no device: it was let in by a version of the app that did not encrypt
 * calls, and what it hears and says is open to the media server. A connection to an encrypted call always names one, so the
 * calls that run on through a restart are left alone. One that cannot be ended does not keep the others: they are ended first,
 * and then it rejects, so that it is tried again.
 */
export async function endUnencryptedCalls(): Promise<void> {
  const config = readVoiceConfig();
  if (!config) return;
  const channels = await prisma.channel.findMany({ where: { kind: "VOICE" }, select: { id: true, serverId: true } });
  if (channels.length === 0) return;
  const serverOf = new Map(channels.map((channel) => [channel.id, channel.serverId]));
  const failures: unknown[] = [];
  const failed = (error: unknown) => void failures.push(error);
  for (const room of await openRooms(config, [...serverOf.keys()])) {
    const connections = await connectionsIn(config, room).catch((error) => {
      failed(error);
      return [];
    });
    for (const { identity, deviceId } of connections) {
      if (deviceId || !identity) continue;
      try {
        const { count } = await prisma.voiceParticipant.deleteMany({ where: { userId: identity, channelId: room } });
        if (count > 0) publish(serverOf.get(room)!, { type: "voice.left", channelId: room, userId: identity, audience: await channelAudience(room) });
      } catch (error) {
        failed(error);
      }
      await removeParticipant(config, room, identity).catch(failed);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, `${failures.length} unencrypted connections could not be ended`);
}

const SWEEP_RETRY_MIN_MS = 5_000;
const SWEEP_RETRY_MAX_MS = 60_000;
/**
 * A release starts the new version beside the old one, which goes on letting people in until it is replaced, with tokens that are
 * good for ten minutes. So the start's look is repeated once the old version is gone, and once its last token is.
 */
const SWEEP_AGAIN_MS = [5 * 60_000, 15 * 60_000];

function sweepUntilDone(wait = SWEEP_RETRY_MIN_MS): void {
  endUnencryptedCalls().catch((error) => {
    logged("Ending the calls that are not encrypted failed, and is tried again")(error);
    setTimeout(() => sweepUntilDone(Math.min(wait * 2, SWEEP_RETRY_MAX_MS)), wait).unref?.();
  });
}

/**
 * Ends the calls that are not encrypted when the process starts (src/instrumentation.ts), which is when a release that encrypts
 * calls takes over from one that did not, and twice more after it. A media server that does not answer is asked until it has.
 */
export function startUnencryptedCallsEnd(): void {
  sweepUntilDone();
  for (const wait of SWEEP_AGAIN_MS) setTimeout(() => sweepUntilDone(), wait).unref?.();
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
