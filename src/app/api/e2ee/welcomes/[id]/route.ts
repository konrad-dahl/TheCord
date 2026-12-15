import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { liveDevice, notFound, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * DELETE /api/e2ee/welcomes/[id]
 * The device the welcome is for has joined with it and is done with it. A welcome of someone else's device is 404.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { id } = await context.params;
    const welcome = await prisma.e2eeWelcome.findUnique({ where: { id } });
    if (!welcome || !(await liveDevice(user.id, welcome.deviceId))) return notFound("Welcome not found");
    await prisma.e2eeWelcome.deleteMany({ where: { id } });
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return serverError("DELETE /api/e2ee/welcomes/[id]", error);
  }
}));
