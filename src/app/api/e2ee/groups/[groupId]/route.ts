import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { groupFor, notFound, num, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ groupId: string }>;
}

/**
 * GET /api/e2ee/groups/[groupId]
 * The state of a group for a person with a device in it: { groupId, serverId, epoch, lastSeq, devices: [{ deviceId, userId,
 * addedEpoch }] }. Anyone else gets 404.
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
      epoch: num(group.epoch),
      lastSeq: num(group.nextSeq),
      devices: roster.map((r) => ({ deviceId: r.deviceId, userId: r.userId, addedEpoch: num(r.addedEpoch) })),
    });
  } catch (error) {
    return serverError("GET /api/e2ee/groups/[groupId]", error);
  }
});
