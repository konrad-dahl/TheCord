import { shownName } from "@/lib/sealed-names";
import { NextRequest, NextResponse } from "next/server";
import { MemberRole } from "@prisma/client";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { isServerOwner } from "@/lib/rbac";
import { transferOwnershipSchema } from "@/lib/validations/member";
import { MemberGoneError, writeAudit } from "@/lib/moderation-db";
import { publish } from "@/lib/realtime/bus";
import { toRealtimeChannel } from "@/lib/realtime/channel";
import { guardMutation } from "@/lib/same-origin";
import { MODERATION_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";

/** Thrown inside the transfer when the caller stopped being the owner since the check, so nothing is written. */
class NotOwnerAnymoreError extends Error {}

/**
 * POST /api/servers/[id]/transfer  { userId }
 * Hand the server to another member: the member with that account becomes OWNER and the old owner MODERATOR, and the
 * server's ownerId follows. One audit entry, TRANSFER (the old owner as actor, the new one as target), written in the
 * same transaction. Every step is conditional on what it expects to find, so two overlapping requests, or a member who
 * leaves at the same moment, cannot leave a server with two owners or with none.
 * Authorization: the server's owner only (403 for anyone else). The target has to be another member of the server (404).
 */
export const POST = guardMutation(withStorableParams(async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id: serverId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }
    const tooMany = await storedRateRefusal("moderation", user.id, MODERATION_RATE);
    if (tooMany) return tooMany;

    // Destructive: a proof of the second factor younger than ten minutes, and never an impersonated session
    const stale = await requireFreshProof(user, request.headers);
    if (stale) return stale;

    if (!(await isServerOwner(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only the server owner can hand the server over" }, { status: 403 });
    }

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const validation = transferOwnershipSchema.safeParse(read.data);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }
    const { userId } = validation.data;

    if (userId === user.id) {
      return NextResponse.json({ error: "The server is already yours" }, { status: 400 });
    }

    const target = await prisma.member.findFirst({ where: { serverId, userId }, select: { id: true, role: true } });
    if (!target) {
      return NextResponse.json({ error: "Member not found" }, { status: 404 });
    }

    try {
      await prisma.$transaction(async (tx) => {
        // The old owner first, so there is never a moment with two owners; each step names the state it expects
        const server = await tx.server.updateMany({ where: { id: serverId, ownerId: user.id }, data: { ownerId: userId } });
        if (server.count === 0) throw new NotOwnerAnymoreError();
        const demoted = await tx.member.updateMany({
          where: { serverId, userId: user.id, role: MemberRole.OWNER },
          data: { role: MemberRole.MODERATOR },
        });
        if (demoted.count === 0) throw new NotOwnerAnymoreError();
        const promoted = await tx.member.updateMany({ where: { serverId, userId }, data: { role: MemberRole.OWNER } });
        if (promoted.count === 0) throw new MemberGoneError();
        await writeAudit(tx, { serverId, action: "TRANSFER", actorId: user.id, targetId: userId });
      });
    } catch (error) {
      if (error instanceof NotOwnerAnymoreError) {
        return NextResponse.json({ error: "Forbidden: Only the server owner can hand the server over" }, { status: 403 });
      }
      if (error instanceof MemberGoneError) {
        return NextResponse.json({ error: "Member not found" }, { status: 404 });
      }
      throw error;
    }

    // A guest who becomes the owner reads every private channel from now on: those they were not on come into their list
    if (target.role === MemberRole.GUEST) {
      const privateChannels = await prisma.channel.findMany({
        where: { serverId, isPrivate: true },
        include: { members: { where: { memberId: target.id }, select: { memberId: true } } },
      });
      for (const channel of privateChannels.filter((c) => c.members.length === 0)) {
        publish(serverId, { type: "channel.updated", channel: toRealtimeChannel(channel), audience: [userId] });
      }
    }
    // Every open client asks the page again, so the roles in the member list, the header and the settings follow
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { name: true, nameSealed: true } });
    if (server) publish(serverId, { type: "server.updated", name: shownName(server) });

    return NextResponse.json({ success: true, ownerId: userId });
  } catch (error) {
    console.error("POST /api/servers/[id]/transfer error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
