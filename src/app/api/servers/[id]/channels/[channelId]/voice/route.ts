import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { canReadChannel, channelAudience } from "@/lib/channel-access";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember, getVoiceAccess } from "@/lib/rbac";
import { liveDevice } from "@/lib/e2ee-server/access";
import { privateChannelRefusal } from "@/lib/e2ee-server/private-channels";
import { readOptionalBody } from "@/lib/read-body";
import { timeoutRefusal } from "@/lib/moderation-db";
import { displayName } from "@/lib/display-name";
import { publish } from "@/lib/realtime/bus";
import { toVoiceWire } from "@/lib/voice-db";
import { readVoiceConfig } from "@/lib/voice/config";
import { connectionOf, mintJoinToken, removeParticipant } from "@/lib/voice/livekit";
import { voiceJoinSchema, voiceStateSchema } from "@/lib/validations/voice";

/** How old a place nobody is connected to has to be before it is a move that was missed, and not a join of another device on its way in. */
const SETTLED_MS = 10_000;

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/**
 * POST /api/servers/[id]/channels/[channelId]/voice
 * Join a voice channel (requires membership; a member who is timed out is refused with the time and the reason). The
 * answer is what the browser connects to the media server with: its address and a token for this one room, made
 * without the right to speak when the member may not (a guest in a restricted server, a member a moderator muted);
 * `canSpeakIfUnmuted` says whether they could if no moderator had muted them, so a client knows a lifted mute is enough.
 * A person is in one voice channel at a time: joining another moves them, and the room they left is told to drop them.
 * Joining the channel the person is already in gives a new token and changes nothing else, so a reload or a lost
 * connection can ask again. 503 when voice is not set up on this installation.
 * Calls are end-to-end encrypted: the body is `{ deviceId, voiceE2ee: 1 }` and the token carries the device's id as its
 * metadata. 409 for a private channel; 409 `end_to_end_required` for a join without that body; 409 `device_not_in_group`
 * for a device that is revoked, not the person's or not in the server's group.
 * A device that comes back by itself says so (`again`), and never takes the call from where the person is now: 409 `elsewhere`
 * when another device of theirs is connected or they are in another server's call, `moved` with the `channelId` they were moved
 * to meanwhile, `settling` when that is too fresh to tell from a join, and `ended` for a removed one that has no place any more.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(req.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId, channelId } = await context.params;

    const access = await getVoiceAccess(user.id, serverId);
    if (!access) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    const timedOut = await timeoutRefusal(user.id, serverId);
    if (timedOut) return timedOut;

    // The channel has to be a voice channel of this server's
    const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { id: true, kind: true, isPrivate: true } });
    // A private channel is a missing one to everyone who may not read it
    if (!channel || !(await canReadChannel(user.id, channelId))) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }
    if (channel.kind !== "VOICE") {
      return NextResponse.json({ error: "This is not a voice channel" }, { status: 400 });
    }

    const config = readVoiceConfig();
    if (!config) {
      return NextResponse.json({ error: "Voice is not available" }, { status: 503 });
    }

    // Every refusal comes before anything is written.
    // The keys of a call are the server's group's, which every member holds, listed on a private channel or not
    if (channel.isPrivate) return privateChannelRefusal("Voice is not available in private channels on an encrypted server yet");

    const body = await readOptionalBody(req, voiceJoinSchema);
    if (!body.ok) {
      return NextResponse.json({ error: "Calls are end-to-end encrypted: reload the page, accept the update if you are asked, and join again", code: "end_to_end_required" }, { status: 409 });
    }
    const { deviceId, again } = body.data;
    // One answer for a revoked device, another person's and one outside the group: an id tells nothing
    const inGroup =
      (await liveDevice(user.id, deviceId)) &&
      (await prisma.e2eeGroupMember.findFirst({ where: { deviceId, userId: user.id, group: { serverId, channelId: null, closedAt: null } } }));
    if (!inGroup) {
      return NextResponse.json({ error: "This device is not in the server's encrypted group yet", code: "device_not_in_group" }, { status: 409 });
    }

    // One row per person: the unique userId makes a second join move the first
    const previous = await prisma.voiceParticipant.findUnique({
      where: { userId: user.id },
      select: { channelId: true, joinedAt: true, channel: { select: { serverId: true } } },
    });
    if (again) {
      const away = (code: string, more = {}) => NextResponse.json({ error: "This device is no longer in the call", code, ...more }, { status: 409 });
      if (!previous && again === "removed") return away("ended");
      if (previous) {
        if (previous.channel.serverId !== serverId) return away("elsewhere");
        // A media server that does not answer cannot say: the try goes on, and fails or not where it connects
        const connected = await connectionOf(config, previous.channelId, user.id).catch(() => null);
        if (connected?.deviceId && connected.deviceId !== deviceId) return away("elsewhere");
        if (previous.channelId !== channelId) {
          return Date.now() - previous.joinedAt.getTime() < SETTLED_MS ? away("settling") : away("moved", { channelId: previous.channelId });
        }
      }
    }
    let row;
    try {
      const joinedAt = new Date();
      row = await prisma.voiceParticipant.upsert({
        where: { userId: user.id },
        create: { userId: user.id, channelId, joinedAt },
        update: { channelId, joinedAt },
      });
    } catch (error) {
      // The channel was deleted between the check and the write
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
        return NextResponse.json({ error: "Channel not found" }, { status: 404 });
      }
      throw error;
    }

    const participant = toVoiceWire(row, access.member);
    const changed = !previous || previous.channelId !== channelId;
    if (previous && previous.channelId !== channelId) {
      // They are leaving the room they were in: the other clients take them out of it, and the room drops them
      if (previous.channel.serverId !== serverId) {
        publish(previous.channel.serverId, { type: "voice.left", channelId: previous.channelId, userId: user.id, audience: await channelAudience(previous.channelId) });
      }
      removeParticipant(config, previous.channelId, user.id).catch((error) => console.error("Removing a person from a voice room failed:", error));
    }
    if (changed) publish(serverId, { type: "voice.joined", participant, audience: await channelAudience(channelId) });

    const token = mintJoinToken(config, {
      room: channelId,
      identity: user.id,
      name: displayName(user),
      canPublish: access.canSpeak,
      deviceId,
    });

    return NextResponse.json({ url: config.url, token, canSpeak: access.canSpeak, canSpeakIfUnmuted: access.canSpeakIfUnmuted, participant });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels/[channelId]/voice error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));

/**
 * DELETE /api/servers/[id]/channels/[channelId]/voice
 * Leave the voice channel. Always answers success, also when the person was not in it: leaving is what they want, and
 * the browser sends it while a page closes, when it cannot wait for an answer. It needs no membership, so a person can
 * always clear their own place. `?since=` names the place by its `joinedAt`, and only that one is left: a device that
 * gives up late does not take the person out of the call they have joined from another one.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(req.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId, channelId } = await context.params;

    const since = new Date(req.nextUrl.searchParams.get("since") ?? NaN);
    const named = Number.isNaN(since.getTime()) ? {} : { joinedAt: since };
    const removed = await prisma.voiceParticipant.deleteMany({ where: { userId: user.id, channelId, channel: { serverId }, ...named } });
    if (removed.count > 0) {
      publish(serverId, { type: "voice.left", channelId, userId: user.id, audience: await channelAudience(channelId) });
      const config = readVoiceConfig();
      if (config) removeParticipant(config, channelId, user.id).catch((error) => console.error("Removing a person from a voice room failed:", error));
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/channels/[channelId]/voice error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));

/**
 * PATCH /api/servers/[id]/channels/[channelId]/voice
 * What a person in the room says about themselves: `muted` (their microphone is off) and `deafened` (they hear nothing,
 * which leaves the microphone off too). Both are kept and published as voice.updated. 404 when the person is not in this
 * room. Who is speaking is not told here: each device in the call measures it (lib/voice/levels.ts).
 */
export const PATCH = guardMutation(withStorableParams(async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(req.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId, channelId } = await context.params;

    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    let validation;
    try {
      validation = voiceStateSchema.safeParse(await req.json());
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }
    const { muted, deafened } = validation.data;

    const current = await prisma.voiceParticipant.findFirst({ where: { userId: user.id, channelId, channel: { serverId } } });
    if (!current) {
      return NextResponse.json({ error: "You are not in this voice channel" }, { status: 404 });
    }

    let row = current;
    const stateChanged = (muted !== undefined && muted !== current.muted) || (deafened !== undefined && deafened !== current.deafened);
    if (stateChanged) {
      try {
        row = await prisma.voiceParticipant.update({
          where: { userId: user.id, channelId },
          data: { ...(muted !== undefined ? { muted } : {}), ...(deafened !== undefined ? { deafened } : {}) },
        });
      } catch (error) {
        // They left (or were moved) between the read and the write
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
          return NextResponse.json({ error: "You are not in this voice channel" }, { status: 404 });
        }
        throw error;
      }
    }

    const participant = toVoiceWire(row, member);
    if (stateChanged) publish(serverId, { type: "voice.updated", participant, audience: await channelAudience(channelId) });

    return NextResponse.json({ participant });
  } catch (error) {
    console.error("PATCH /api/servers/[id]/channels/[channelId]/voice error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
