import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { notFound, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ deviceId: string }>;
}

/**
 * DELETE /api/e2ee/devices/[deviceId]
 * Revokes one of the caller's devices. It is refused everywhere from then on, and its key packages, its waiting welcomes, its
 * pending joins and its place in every group's list are deleted in one transaction. The row stays, so the id is never reused.
 * Revoking a device that is already revoked, or is not the caller's, answers 404.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { deviceId } = await context.params;
    const revoked = await prisma.$transaction(async (tx) => {
      const marked = await tx.e2eeDevice.updateMany({ where: { id: deviceId, userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (marked.count !== 1) return false;
      await tx.e2eeKeyPackage.deleteMany({ where: { deviceId } });
      await tx.e2eeWelcome.deleteMany({ where: { deviceId } });
      await tx.e2eePendingJoin.deleteMany({ where: { deviceId } });
      await tx.e2eeGroupMember.deleteMany({ where: { deviceId } });
      return true;
    });
    return revoked ? NextResponse.json({ revoked: true }) : notFound("Device not found");
  } catch (error) {
    return serverError("DELETE /api/e2ee/devices/[deviceId]", error);
  }
}));
