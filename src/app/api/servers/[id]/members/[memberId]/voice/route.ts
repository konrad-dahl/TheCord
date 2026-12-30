import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { canReadChannel, channelAudience } from "@/lib/channel-access";
import { privateChannelRefusal } from "@/lib/e2ee-server/private-channels";
import { voiceE2eeEnabled } from "@/lib/voice/e2ee-flag";
import { NextRequest, NextResponse } from "next/server";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canSpeakInCall, resolveVoiceAction } from "@/lib/rbac";
import { publish } from "@/lib/realtime/bus";
import { toVoiceWire } from "@/lib/voice-db";
import { readVoiceConfig } from "@/lib/voice/config";
import { MediaServerError, removeParticipant, setCanPublish } from "@/lib/voice/livekit";
import { clearSpeaking } from "@/lib/voice/speaking";
import { micOpen } from "@/lib/voice/state";
import { voiceModerationSchema } from "@/lib/validations/voice";

type Context = { params: Promise<{ id: string; memberId: string }> };

/**
 * PATCH /api/servers/[id]/members/[memberId]/voice
 * Mute or move another member in voice. Body: `{ muted?, moveTo? }`.
 * - `muted: true` takes away the member's right to speak: it is kept on the membership, so it holds until `muted: false`
 *   lifts it, also after they leave a voice channel and join another; if they are in a room now, the media server stops
 *   what they send at once. A member who is not in voice can be muted and unmuted too.
 * - `moveTo` is the id of a voice channel of this server. The member has to be in a voice channel of this server (409
 *   otherwise); they are moved to the new one, every client sees them there (voice.joined), and the member's own
 *   connections hear voice.moved and connect to the new room. While calls are end-to-end encrypted nobody is moved into a
 *   private voice channel (409; 404 for a mover who may not read it): the member's own join would be refused.
 * Authorization: the ladder of canKickMember. An owner may do it to moderators and guests, a moderator to guests; nobody
 * to themselves, an equal role or a higher one (403). 503 when voice is not set up, 502 when the media server did not
 * take a mute (nothing is changed then).
 */
export const PATCH = guardMutation(withStorableParams(async function PATCH(request: NextRequest, context: Context) {
  try {
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }

    const { id: serverId, memberId } = await context.params;

    const action = await resolveVoiceAction(user.id, memberId, serverId);
    if (!action) {
      return NextResponse.json({ error: "Forbidden: You do not have permission to mute or move this member" }, { status: 403 });
    }

    let validation;
    try {
      validation = voiceModerationSchema.safeParse(await request.json());
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }
    const { muted, moveTo } = validation.data;

    const config = readVoiceConfig();
    if (!config) {
      return NextResponse.json({ error: "Voice is not available" }, { status: 503 });
    }

    const { target } = action;
    const targetUserId = target.userId;
    let row = await prisma.voiceParticipant.findFirst({ where: { userId: targetUserId, channel: { serverId } } });

    let destination: { id: string; isPrivate: boolean } | null = null;
    if (moveTo !== undefined) {
      if (!row) {
        return NextResponse.json({ error: "That member is not in a voice channel" }, { status: 409 });
      }
      destination = await prisma.channel.findFirst({ where: { id: moveTo, serverId, kind: "VOICE" }, select: { id: true, isPrivate: true } });
      const closed = voiceE2eeEnabled() && destination?.isPrivate === true;
      if (!destination || (closed && !(await canReadChannel(user.id, destination.id)))) {
        return NextResponse.json({ error: "Voice channel not found" }, { status: 404 });
      }
      if (closed) return privateChannelRefusal("Voice is not available in private channels on an encrypted server yet");
    }

    // The media server first: when it does not take the mute, nothing is recorded as if it had
    let voiceMuted = target.voiceMuted;
    if (muted !== undefined) {
      if (row) {
        try {
          await setCanPublish(config, row.channelId, targetUserId, canSpeakInCall(target.role, action.actor.server.isRestricted, muted));
        } catch (error) {
          if (error instanceof MediaServerError) {
            return NextResponse.json({ error: "The media server did not answer" }, { status: 502 });
          }
          throw error;
        }
      }
      if (muted !== target.voiceMuted) {
        await prisma.member.update({ where: { id: memberId }, data: { voiceMuted: muted } });
      }
      voiceMuted = muted;
    }

    const current = { id: target.id, role: target.role, voiceMuted };
    const mutedChanged = muted !== undefined && muted !== target.voiceMuted;

    if (row && destination && destination.id !== row.channelId) {
      const from = row.channelId;
      row = await prisma.voiceParticipant.update({ where: { userId: targetUserId }, data: { channelId: destination.id, joinedAt: new Date() } });
      clearSpeaking(targetUserId);
      // The old room drops them; their own client connects to the new one when it hears voice.moved
      removeParticipant(config, from, targetUserId).catch((error) => console.error("Removing a person from a voice room failed:", error));
      publish(serverId, { type: "voice.joined", participant: toVoiceWire(row, current), audience: await channelAudience(destination.id) });
      publish(serverId, { type: "voice.moved", userId: targetUserId, channelId: destination.id });
    } else if (row && mutedChanged) {
      const participant = toVoiceWire(row, current);
      publish(serverId, { type: "voice.updated", participant, audience: await channelAudience(row.channelId) });
      if (!micOpen(participant) && clearSpeaking(targetUserId)) {
        publish(serverId, { type: "voice.speaking", channelId: row.channelId, userId: targetUserId, speaking: false, audience: await channelAudience(row.channelId) });
      }
    }

    return NextResponse.json({ success: true, participant: row ? toVoiceWire(row, current) : null });
  } catch (error) {
    console.error("PATCH /api/servers/[id]/members/[memberId]/voice error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
