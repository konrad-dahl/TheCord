import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveMemberAction } from "@/lib/rbac";
import { optionalReasonSchema, timeoutMemberSchema } from "@/lib/validations/moderation";
import { cleanReason } from "@/lib/moderation";
import { toTimeoutWire, writeAudit } from "@/lib/moderation-db";
import { readOptionalBody } from "@/lib/read-body";
import { publish } from "@/lib/realtime/bus";
import { guardMutation } from "@/lib/same-origin";
import { dropVoice } from "@/lib/voice-db";
import { MODERATION_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";

type Context = { params: Promise<{ id: string; memberId: string }> };

/**
 * PUT /api/servers/[id]/members/[memberId]/timeout
 * Time a member out: they keep reading and cannot post (a message, a reply, a reaction, a file or an edit) until the time
 * is up. Body: `{ durationSeconds, reason }`: 60 to 604800 seconds (a minute to a week) and a required reason of at most
 * 300 characters. A member who is already timed out gets the new timeout in place of the old one.
 * Authorization: the ladder of canKickMember. The timeout and the audit entry are written in one transaction, and the
 * timed-out person's own connections hear of it (member.timedout), so their composer changes at once.
 */
export const PUT = guardMutation(withStorableParams(async function PUT(request: NextRequest, context: Context) {
  try {
    const { id: serverId, memberId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }
    const tooMany = await storedRateRefusal("moderation", user.id, MODERATION_RATE);
    if (tooMany) return tooMany;

    const action = await resolveMemberAction(user.id, memberId, serverId);
    if (!action) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to time out this member" },
        { status: 403 }
      );
    }

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const validation = timeoutMemberSchema.safeParse(read.data);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }
    const { durationSeconds, reason } = validation.data;
    const targetUserId = action.target.userId;
    const until = new Date(Date.now() + durationSeconds * 1000);

    const [timeout] = await prisma.$transaction([
      prisma.timeout.upsert({
        where: { serverId_userId: { serverId, userId: targetUserId } },
        create: { serverId, userId: targetUserId, until, reason, issuedById: user.id },
        update: { until, reason, issuedById: user.id, createdAt: new Date() },
      }),
      writeAudit(prisma, { serverId, action: "TIMEOUT", actorId: user.id, targetId: targetUserId, reason, durationSeconds }),
    ]);

    publish(serverId, { type: "member.timedout", userId: targetUserId, ...toTimeoutWire(timeout) });
    // They may not speak while it lasts: a voice channel they are in lets go of them (the join route refuses them until it ends)
    await dropVoice(serverId, [targetUserId]);

    return NextResponse.json({ success: true, timeout: { userId: targetUserId, ...toTimeoutWire(timeout) } });
  } catch (error) {
    console.error("PUT /api/servers/[id]/members/[memberId]/timeout error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));

/**
 * DELETE /api/servers/[id]/members/[memberId]/timeout
 * Lift a timeout before it is over. The body may carry `{ reason }`. 404 when the member is not timed out (a timeout that
 * has run out on its own is not one). Authorization: the ladder of canKickMember. One audit entry.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(request: NextRequest, context: Context) {
  try {
    const { id: serverId, memberId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }
    const tooMany = await storedRateRefusal("moderation", user.id, MODERATION_RATE);
    if (tooMany) return tooMany;

    const action = await resolveMemberAction(user.id, memberId, serverId);
    if (!action) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to lift this timeout" },
        { status: 403 }
      );
    }

    const body = await readOptionalBody(request, optionalReasonSchema);
    if (!body.ok) {
      return NextResponse.json({ error: body.error }, { status: 400 });
    }
    const targetUserId = action.target.userId;

    const lifted = await prisma.$transaction(async (tx) => {
      const removed = await tx.timeout.deleteMany({ where: { serverId, userId: targetUserId, until: { gt: new Date() } } });
      if (removed.count === 0) return false;
      await writeAudit(tx, {
        serverId,
        action: "TIMEOUT_LIFTED",
        actorId: user.id,
        targetId: targetUserId,
        reason: cleanReason(body.data.reason),
      });
      return true;
    });
    if (!lifted) {
      return NextResponse.json({ error: "This member is not timed out" }, { status: 404 });
    }

    publish(serverId, { type: "member.timedout", userId: targetUserId, until: null, reason: null });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/members/[memberId]/timeout error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
