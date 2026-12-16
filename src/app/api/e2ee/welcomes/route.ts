import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { mayBeInGroup } from "@/lib/e2ee-server/removal";
import { uuidSchema } from "@/lib/e2ee-server/schemas";
import { liveDevice, notFound, num, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

/** Welcomes in one answer. */
const WELCOME_PAGE = 50;

/**
 * GET /api/e2ee/welcomes?deviceId=<id>
 * The welcomes waiting for one of the caller's devices, oldest first: { welcomes: [{ id, groupId, epoch, welcome, createdAt }] }.
 * A welcome stays until the device deletes it (DELETE /api/e2ee/welcomes/[id]) once it has joined.
 */
export async function GET(req: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const deviceId = uuidSchema.safeParse(new URL(req.url).searchParams.get("deviceId"));
    if (!deviceId.success) return refuse("A deviceId is needed", 400);
    if (!(await liveDevice(user.id, deviceId.data))) return notFound("Device not found");
    const waiting = await prisma.e2eeWelcome.findMany({ where: { deviceId: deviceId.data }, orderBy: { createdAt: "asc" }, take: WELCOME_PAGE });
    // A welcome for a group the person may no longer be in (kicked, taken off a channel's list) or that was closed is not handed out
    const rows: typeof waiting = [];
    for (const w of waiting) {
      const group = await prisma.e2eeGroup.findUnique({ where: { id: w.groupId } });
      if (group && !group.closedAt && (await mayBeInGroup(group, user.id))) rows.push(w);
    }
    return NextResponse.json({
      welcomes: rows.map((r) => ({ id: r.id, groupId: r.groupId, epoch: num(r.epoch), welcome: encodeBytes(r.welcome), createdAt: r.createdAt.toISOString() })),
    });
  } catch (error) {
    return serverError("GET /api/e2ee/welcomes", error);
  }
}
