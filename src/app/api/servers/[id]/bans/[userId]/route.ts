import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { optionalReasonSchema } from "@/lib/validations/moderation";
import { cleanReason, outranks } from "@/lib/moderation";
import { getBan, writeAudit } from "@/lib/moderation-db";
import { readOptionalBody } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { MODERATION_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";

/**
 * DELETE /api/servers/[id]/bans/[userId]
 * Lift a ban: the person may join through the invite link again, as a guest. The body may carry `{ reason }`. 404 when
 * the person is not banned from this server.
 * Authorization: the ladder again, over the role the person had when they were banned (the ban keeps it): an Owner lifts
 * any ban, a Moderator the bans of guests. One audit entry.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string; userId: string }> }
) {
  try {
    const { id: serverId, userId: targetUserId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }
    const tooMany = await storedRateRefusal("moderation", user.id, MODERATION_RATE);
    if (tooMany) return tooMany;

    const actor = await getServerMember(user.id, serverId);
    const ban = actor ? await getBan(targetUserId, serverId) : null;
    // Someone outside the server learns nothing about its bans
    if (!actor) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }
    if (!ban) {
      return NextResponse.json({ error: "Ban not found" }, { status: 404 });
    }
    if (!outranks(actor.role, ban.role)) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to lift this ban" },
        { status: 403 }
      );
    }

    const body = await readOptionalBody(request, optionalReasonSchema);
    if (!body.ok) {
      return NextResponse.json({ error: body.error }, { status: 400 });
    }

    const lifted = await prisma.$transaction(async (tx) => {
      const removed = await tx.ban.deleteMany({ where: { serverId, userId: targetUserId } });
      if (removed.count === 0) return false;
      await writeAudit(tx, {
        serverId,
        action: "UNBAN",
        actorId: user.id,
        targetId: targetUserId,
        reason: cleanReason(body.data.reason),
      });
      return true;
    });
    if (!lifted) {
      return NextResponse.json({ error: "Ban not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/bans/[userId] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
