import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { createGroupSchema, uuidSchema } from "@/lib/e2ee-server/schemas";
import { MAX_GROUPS_PER_DEVICE, WRITE_RATE } from "@/lib/e2ee-server/limits";
import { invalid, isServerMember, limited, liveDevice, notFound, num, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

/**
 * GET /api/e2ee/groups?deviceId=<id>
 * The groups one of the caller's devices is in: { groups: [{ groupId, serverId, epoch }] }. A group of a server the caller
 * has left is left out.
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

    const roster = await prisma.e2eeGroupMember.findMany({ where: { deviceId: deviceId.data }, select: { groupId: true } });
    const groups = await prisma.e2eeGroup.findMany({ where: { id: { in: roster.map((r) => r.groupId) } }, orderBy: { createdAt: "asc" } });
    const servers = new Set((await prisma.member.findMany({ where: { userId: user.id }, select: { serverId: true } })).map((m) => m.serverId));
    return NextResponse.json({
      groups: groups.filter((g) => !g.serverId || servers.has(g.serverId)).map((g) => ({ groupId: g.id, serverId: g.serverId, epoch: num(g.epoch) })),
    });
  } catch (error) {
    return serverError("GET /api/e2ee/groups", error);
  }
}

/**
 * POST /api/e2ee/groups { deviceId, serverId? }
 * Makes a group in epoch 0 with the caller's device as its only member. With a `serverId` the caller must be a member of that
 * server, and the group is for its members only. A device is in at most MAX_GROUPS_PER_DEVICE groups. Answers 201
 * { groupId, serverId, epoch: 0 }.
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("write", user.id, WRITE_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = createGroupSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    const { deviceId, serverId = null } = parsed.data;

    if (!(await liveDevice(user.id, deviceId))) return notFound("Device not found");
    if (serverId && !(await isServerMember(user.id, serverId))) return notFound("Server not found");
    if ((await prisma.e2eeGroupMember.count({ where: { deviceId } })) >= MAX_GROUPS_PER_DEVICE) {
      return refuse(`A device can be in at most ${MAX_GROUPS_PER_DEVICE} groups`, 409);
    }

    const group = await prisma.$transaction(async (tx) => {
      const made = await tx.e2eeGroup.create({ data: { serverId } });
      await tx.e2eeGroupMember.create({ data: { groupId: made.id, deviceId, userId: user.id, addedEpoch: BigInt(0) } });
      return made;
    });
    return NextResponse.json({ groupId: group.id, serverId: group.serverId, epoch: 0 }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/groups", error);
  }
});
