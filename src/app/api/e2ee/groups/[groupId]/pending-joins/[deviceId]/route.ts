import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { groupFor, notFound, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ groupId: string; deviceId: string }>;
}

/**
 * DELETE /api/e2ee/groups/[groupId]/pending-joins/[deviceId]
 * Withdraws a device's request to join (by the person it belongs to) or declines it (by a person with a device in the group).
 * Anyone else, and a request that does not exist, gets 404.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { groupId, deviceId } = await context.params;
    const pending = await prisma.e2eePendingJoin.findFirst({ where: { groupId, deviceId } });
    if (!pending || (pending.userId !== user.id && !(await groupFor(user.id, groupId)))) return notFound("Request not found");
    await prisma.e2eePendingJoin.deleteMany({ where: { id: pending.id } });
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return serverError("DELETE /api/e2ee/groups/[groupId]/pending-joins/[deviceId]", error);
  }
}));
