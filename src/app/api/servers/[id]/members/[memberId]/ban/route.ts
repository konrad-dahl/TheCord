import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { resolveMemberAction } from "@/lib/rbac";
import { banMemberSchema } from "@/lib/validations/moderation";
import { MemberGoneError, writeAudit } from "@/lib/moderation-db";
import { endStreams } from "@/lib/realtime/stream-guard";
import { publish } from "@/lib/realtime/bus";
import { guardMutation } from "@/lib/same-origin";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { announceRemovals } from "@/lib/e2ee-server/removal";
import { dropVoice } from "@/lib/voice-db";

/**
 * POST /api/servers/[id]/members/[memberId]/ban
 * Ban a member: they are removed from the server and the invite link no longer admits them (the invite page refuses a
 * banned account and says why). Body: `{ reason }`, required, at most 300 characters.
 * Authorization: the ladder of canKickMember. The membership, the ban, the end of any timeout and the audit entry are
 * written in one transaction. The person's open streams end in this request: the route publishes member.removed, which the stream
 * route answers by closing that person's connections, and closes every stream of theirs held for the server (endStreams in
 * lib/realtime/stream-guard.ts), a voice connection included.
 */
export const POST = guardMutation(withStorableParams(async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string; memberId: string }> }
) {
  try {
    const { id: serverId, memberId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }

    // Destructive: a proof of the second factor younger than ten minutes, and never an impersonated session
    const stale = await requireFreshProof(user, request.headers);
    if (stale) return stale;

    const action = await resolveMemberAction(user.id, memberId, serverId);
    if (!action) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to ban this member" },
        { status: 403 }
      );
    }

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const validation = banMemberSchema.safeParse(read.data);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }
    const { reason } = validation.data;
    const targetUserId = action.target.userId;

    let ban;
    try {
      ban = await prisma.$transaction(async (tx) => {
        const removed = await tx.member.deleteMany({ where: { id: memberId, serverId } });
        if (removed.count === 0) throw new MemberGoneError();

        const row = await tx.ban.upsert({
          where: { serverId_userId: { serverId, userId: targetUserId } },
          create: { serverId, userId: targetUserId, role: action.target.role, reason, bannedById: user.id },
          update: { role: action.target.role, reason, bannedById: user.id, createdAt: new Date() },
        });
        // A ban ends whatever timeout the person was under: it is not what they come back to if the ban is lifted
        await tx.timeout.deleteMany({ where: { serverId, userId: targetUserId } });
        await writeAudit(tx, { serverId, action: "BAN", actorId: user.id, targetId: targetUserId, reason });
        return row;
      });
    } catch (error) {
      if (error instanceof MemberGoneError) {
        return NextResponse.json({ error: "Member not found" }, { status: 404 });
      }
      throw error;
    }

    // The membership is gone: their stream ends, and their messages lose the author in every open list
    publish(serverId, { type: "member.removed", userId: targetUserId, memberId });
    endStreams(targetUserId, { serverId });
    // A ban closes the groups of the server to the person at once; an admin's device takes their devices out of the trees
    if (e2eeEnabled()) await announceRemovals({ serverId });
    // ...and so is their place in a voice channel
    await dropVoice(serverId, [targetUserId]);

    return NextResponse.json({
      success: true,
      ban: { userId: ban.userId, reason: ban.reason, createdAt: ban.createdAt },
    });
  } catch (error) {
    console.error("POST /api/servers/[id]/members/[memberId]/ban error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
