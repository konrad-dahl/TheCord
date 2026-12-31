import { NextRequest, NextResponse } from "next/server";
import { staffReadByRole } from "@/lib/channel-access";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { announceRemovals } from "@/lib/e2ee-server/removal";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { MemberRole } from "@prisma/client";
import { isServerOwner, resolveMemberAction } from "@/lib/rbac";
import { updateMemberRoleSchema } from "@/lib/validations/member";
import { optionalReasonSchema } from "@/lib/validations/moderation";
import { cleanReason } from "@/lib/moderation";
import { MemberGoneError, writeAudit } from "@/lib/moderation-db";
import { readOptionalBody } from "@/lib/read-body";
import { PUBLIC_USER_SELECT, toPublicMember } from "@/lib/public-user";
import { endStreams } from "@/lib/realtime/stream-guard";
import { publish } from "@/lib/realtime/bus";
import { toRealtimeChannel } from "@/lib/realtime/channel";
import { roleCanModerate } from "@/lib/moderation";
import { guardMutation } from "@/lib/same-origin";
import { dropVoice } from "@/lib/voice-db";
import { MODERATION_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";

/**
 * PATCH /api/servers/[id]/members/[memberId]
 * Update member role (Owner only). A change writes one ROLE_CHANGE audit entry in the same transaction and publishes
 * member.updated on the server stream.
 * Authorization: Server owner only
 */
export const PATCH = guardMutation(withStorableParams(async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string; memberId: string }> }
) {
  try {
    const { id: serverId, memberId } = await context.params;

    // Step 1: Authenticate user
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized: No valid session" },
        { status: 401 }
      );
    }
    const tooMany = await storedRateRefusal("moderation", user.id, MODERATION_RATE);
    if (tooMany) return tooMany;

    // Destructive: a proof of the second factor younger than ten minutes, and never an impersonated session
    const stale = await requireFreshProof(user, request.headers);
    if (stale) return stale;

    // Step 2: Check ownership (RBAC)
    const canManageRoles = await isServerOwner(user.id, serverId);

    if (!canManageRoles) {
      return NextResponse.json(
        { error: "Forbidden: Only the server owner can change roles" },
        { status: 403 }
      );
    }

    // Step 4: Validate request body
    const read = await readJson(request);
    if (!read.ok) return read.response;
    const validation = updateMemberRoleSchema.safeParse(read.data);

    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.issues[0].message },
        { status: 400 }
      );
    }

    const { role } = validation.data;

    // Step 5: Get target member
    const targetMember = await prisma.member.findUnique({
      where: { id: memberId },
      include: { user: true },
    });

    if (!targetMember) {
      return NextResponse.json(
        { error: "Member not found" },
        { status: 404 }
      );
    }

    // Step 6: Verify target belongs to this server
    if (targetMember.serverId !== serverId) {
      return NextResponse.json(
        { error: "Member does not belong to this server" },
        { status: 400 }
      );
    }

    // Step 7: Prevent changing owner role
    if (targetMember.role === MemberRole.OWNER) {
      return NextResponse.json(
        { error: "Cannot change the role of the server owner" },
        { status: 403 }
      );
    }

    // Step 8: Update the role and write the audit entry together. The update names what it expects (a member of this
    // server who is not the owner), so a hand-over a moment before cannot be overwritten; a member gone since the check
    // leaves no entry. A role the member already has changes nothing and writes nothing.
    let changed = false;
    try {
      await prisma.$transaction(async (tx) => {
        if (targetMember.role === role) return;
        const updated = await tx.member.updateMany({
          where: { id: memberId, serverId, role: { not: MemberRole.OWNER } },
          data: { role },
        });
        if (updated.count === 0) throw new MemberGoneError();
        await writeAudit(tx, { serverId, action: "ROLE_CHANGE", actorId: user.id, targetId: targetMember.userId, role });
        changed = true;
      });
    } catch (error) {
      if (error instanceof MemberGoneError) {
        return NextResponse.json({ error: "Member not found" }, { status: 404 });
      }
      throw error;
    }

    const updatedMember = await prisma.member.findUnique({
      where: { id: memberId },
      include: { user: { select: PUBLIC_USER_SELECT } },
    });
    if (!updatedMember) return NextResponse.json({ error: "Member not found" }, { status: 404 });

    // Step 8a: Tell the server's open clients: the member list and the person's own controls change at once
    if (changed) publish(serverId, { type: "member.updated", userId: targetMember.userId, memberId, role });

    // Step 8b: The owner and the moderators read every channel and a guest only the ones they are on, so a change between
    // the two changes what the person reads at once: the private channels they are not on come into their list or leave it
    if (roleCanModerate(targetMember.role) !== roleCanModerate(role) && staffReadByRole()) {
      const privateChannels = await prisma.channel.findMany({
        where: { serverId, isPrivate: true },
        include: { members: { where: { memberId }, select: { memberId: true } } },
      });
      for (const channel of privateChannels.filter((c) => c.members.length === 0)) {
        publish(serverId, {
          type: roleCanModerate(role) ? "channel.updated" : "channel.deleted",
          channel: toRealtimeChannel(channel),
          audience: [targetMember.userId],
        });
      }
    }

    // Step 8c: With the encryption on, no role reads a private channel, but a role is who may commit: a moderator who was
    // demoted is no longer an admin of the groups they are in, and a group that holds a device of someone who no longer
    // qualifies owes a removal (see e2ee-server/removal.ts)
    if (changed && e2eeEnabled()) await announceRemovals({ serverId });

    // Step 9: Return success
    return NextResponse.json({
      success: true,
      member: toPublicMember(updatedMember),
    });
  } catch (error) {
    console.error("PATCH /api/servers/[id]/members/[memberId] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}));

/**
 * DELETE /api/servers/[id]/members/[memberId]
 * Leave or kick. A person who deletes their own member row leaves the server: a guest or a moderator may, and it leaves
 * no ban and no audit entry (the person may join again through the invite link); the owner may not and gets 409
 * `owner_must_transfer` until they have handed the server over (POST .../transfer). The person's live stream ends at once.
 * Kick member from server. The body may carry `{ reason }`; the kick writes one audit entry, in the same transaction.
 * Authorization: the ladder of canKickMember: Owner can kick anyone (except self), Moderator can kick guests.
 * A kick does not stop the person from joining again through the invite link; a ban (POST .../ban) does.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string; memberId: string }> }
) {
  try {
    const { id: serverId, memberId } = await context.params;

    // Step 1: Authenticate user
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized: No valid session" },
        { status: 401 }
      );
    }

    // Step 1b: Their own member row is a leave, not a kick
    const own = await prisma.member.findUnique({ where: { id: memberId }, select: { userId: true, serverId: true } });
    if (own && own.serverId === serverId && own.userId === user.id) {
      return await leaveServer(serverId, memberId, user.id);
    }

    // Step 2: Check if user can kick this member (RBAC)
    const action = await resolveMemberAction(user.id, memberId, serverId);

    if (!action) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to kick this member" },
        { status: 403 }
      );
    }

    // Step 3: The reason, if one was given
    const body = await readOptionalBody(request, optionalReasonSchema);
    if (!body.ok) {
      return NextResponse.json({ error: body.error }, { status: 400 });
    }

    // Step 4: Delete member and write the audit entry together; a member already gone since the check leaves no entry
    try {
      await prisma.$transaction(async (tx) => {
        const removed = await tx.member.deleteMany({ where: { id: memberId, serverId } });
        if (removed.count === 0) throw new MemberGoneError();
        await writeAudit(tx, {
          serverId,
          action: "KICK",
          actorId: user.id,
          targetId: action.target.userId,
          reason: cleanReason(body.data.reason),
        });
      });
    } catch (error) {
      if (error instanceof MemberGoneError) {
        return NextResponse.json({ error: "Member not found" }, { status: 404 });
      }
      throw error;
    }

    // Step 5: Tell the server's open clients: the removed member's stream ends, and their messages lose the author
    publish(serverId, { type: "member.removed", userId: action.target.userId, memberId });
    // and every stream of theirs held for the server ends in this request, whatever holds it
    endStreams(action.target.userId, { serverId });
    // Their devices stay in the server's groups until an admin's device commits their removal; the server cut them off already
    if (e2eeEnabled()) await announceRemovals({ serverId });
    // A kicked person leaves the voice channel they were in
    await dropVoice(serverId, [action.target.userId]);

    // Step 6: Return success
    return NextResponse.json({
      success: true,
      message: "Member kicked successfully",
    });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/members/[memberId] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}));

/**
 * The person leaves the server. The delete names what it expects (their own row, not the owner's), so an owner who is
 * handed the server a moment before cannot be removed by an earlier request, and a second press finds nothing (404).
 */
async function leaveServer(serverId: string, memberId: string, userId: string) {
  const removed = await prisma.member.deleteMany({
    where: { id: memberId, serverId, userId, role: { not: MemberRole.OWNER } },
  });
  if (removed.count === 0) {
    const still = await prisma.member.findUnique({ where: { id: memberId }, select: { role: true } });
    if (still?.role === MemberRole.OWNER) {
      return NextResponse.json(
        { error: "owner_must_transfer", message: "The owner cannot leave: hand the server over first" },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  // The stream of the person ends, and their messages keep the author but lose the membership
  publish(serverId, { type: "member.removed", userId, memberId });
  endStreams(userId, { serverId });
  if (e2eeEnabled()) await announceRemovals({ serverId });
  return NextResponse.json({ success: true, message: "Left the server" });
}
