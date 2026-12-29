import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { pendingJoinSchema } from "@/lib/e2ee-server/schemas";
import { MAX_PENDING_JOINS_PER_GROUP, WRITE_RATE } from "@/lib/e2ee-server/limits";
import { groupAdmins, mayBeInGroup } from "@/lib/e2ee-server/removal";
import { publishToUsers } from "@/lib/realtime/direct";
import { groupFor, invalid, isUniqueViolation, limited, liveDevice, notFound, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ groupId: string }>;
}

/**
 * GET /api/e2ee/groups/[groupId]/pending-joins
 * The devices that asked to be added and have not been: { pending: [{ deviceId, userId, createdAt }] }, for a person with a
 * device in the group. An owner's or a moderator's device reads it and adds those devices with a commit, which closes each one.
 */
export const GET = withStorableParams(async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { groupId } = await context.params;
    if (!(await groupFor(user.id, groupId))) return notFound("Group not found");
    const rows = await prisma.e2eePendingJoin.findMany({ where: { groupId }, orderBy: { createdAt: "asc" } });
    return NextResponse.json({ pending: rows.map((r) => ({ deviceId: r.deviceId, userId: r.userId, createdAt: r.createdAt.toISOString() })) });
  } catch (error) {
    return serverError("GET /api/e2ee/groups/[groupId]/pending-joins", error);
  }
});

/**
 * POST /api/e2ee/groups/[groupId]/pending-joins { deviceId }
 * The caller's device asks to be added to a group of a server the caller is a member of (for the group of a private channel: listed
 * on it) and that it is not in yet. A closed group takes no request. The owners and moderators in the group are told `e2ee.join.requested`. Asking
 * again is answered 200 and changes nothing. A group holds at most MAX_PENDING_JOINS_PER_GROUP waiting devices.
 * Answers 201 { deviceId }; a group the caller may not join is 404.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("write", user.id, WRITE_RATE);
    if (slow) return slow;

    const { groupId } = await context.params;
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = pendingJoinSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    const { deviceId } = parsed.data;

    const group = await prisma.e2eeGroup.findUnique({ where: { id: groupId } });
    if (!group || !group.serverId || group.closedAt || !(await mayBeInGroup(group, user.id))) return notFound("Group not found");
    if (!(await liveDevice(user.id, deviceId))) return notFound("Device not found");
    if (await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId } })) return refuse("That device is already in the group", 409);
    if (await prisma.e2eePendingJoin.findFirst({ where: { groupId, deviceId } })) return NextResponse.json({ deviceId });
    if ((await prisma.e2eePendingJoin.count({ where: { groupId } })) >= MAX_PENDING_JOINS_PER_GROUP) return refuse("Too many devices are waiting to join", 409);

    try {
      await prisma.e2eePendingJoin.create({ data: { groupId, deviceId, userId: user.id } });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return NextResponse.json({ deviceId });
    }
    publishToUsers(await groupAdmins(group), { type: "e2ee.join.requested", groupId });
    return NextResponse.json({ deviceId }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/groups/[groupId]/pending-joins", error);
  }
}));
