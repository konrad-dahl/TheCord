import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { groupFor, notFound, num, serverError, unauthorized } from "@/lib/e2ee-server/access";
import { groupAdmins, pendingRemovals } from "@/lib/e2ee-server/removal";

interface RouteContext {
  params: Promise<{ groupId: string }>;
}

/**
 * GET /api/e2ee/groups/[groupId]
 * The state of a group for a person with a device in it: { groupId, serverId, channelId, closed, epoch, lastSeq, devices: [{ deviceId,
 * userId, addedEpoch }], admins: [userId], pendingRemovals: [{ deviceId, userId }] }, with `firstSeq` for a group that goes on from a restarted one. `admins` are the owners and moderators of the
 * server who are in the group (the role table the server checks a commit against), `pendingRemovals` the devices whose people no
 * longer qualify for it and that a Remove commit owes (see removal.ts). Anyone else, and a person who no longer qualifies, gets 404.
 */
export const GET = withStorableParams(async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { groupId } = await context.params;
    const group = await groupFor(user.id, groupId);
    if (!group) return notFound("Group not found");
    const roster = await prisma.e2eeGroupMember.findMany({ where: { groupId }, orderBy: { createdAt: "asc" } });
    return NextResponse.json({
      groupId: group.id,
      serverId: group.serverId,
      channelId: group.channelId,
      closed: group.closedAt !== null,
      epoch: num(group.epoch),
      lastSeq: num(group.nextSeq),
      ...(group.firstSeq ? { firstSeq: num(group.firstSeq) } : {}),
      devices: roster.map((r) => ({ deviceId: r.deviceId, userId: r.userId, addedEpoch: num(r.addedEpoch) })),
      admins: await groupAdmins(group),
      pendingRemovals: await pendingRemovals(group),
    });
  } catch (error) {
    return serverError("GET /api/e2ee/groups/[groupId]", error);
  }
});
