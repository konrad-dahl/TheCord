import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { cursorSchema } from "@/lib/e2ee-server/schemas";
import { CURSOR_RATE } from "@/lib/e2ee-server/limits";
import { groupFor, invalid, limited, liveDevice, notFound, num, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ groupId: string }>;
}

/**
 * PUT /api/e2ee/groups/[groupId]/cursor { deviceId, seq, epoch }
 * One of the caller's devices says how far it has come in the group: the last message it has gone through and the epoch it has
 * reached. A cursor only moves forward and never past where the group is. What every device has passed is deleted once it is
 * 30 days old (prune.ts). A report is also the device's word that it has stored the group, so a new one can no longer be replaced
 * (unfinished.ts). Answers 200 { seq, epoch } with what was reported, cut to where the group is.
 */
export const PUT = guardMutation(withStorableParams(async function PUT(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("cursor", user.id, CURSOR_RATE);
    if (slow) return slow;

    const { groupId } = await context.params;
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = cursorSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    const { deviceId } = parsed.data;

    const group = await groupFor(user.id, groupId);
    if (!group) return notFound("Group not found");
    if (!(await liveDevice(user.id, deviceId)) || !(await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId } }))) {
      return refuse("That device is not in the group", 403);
    }
    if (group.unstoredById) await prisma.e2eeGroup.updateMany({ where: { id: groupId }, data: { unstoredById: null } });
    const seq = BigInt(parsed.data.seq) < group.nextSeq ? BigInt(parsed.data.seq) : group.nextSeq;
    const epoch = BigInt(parsed.data.epoch) < group.epoch ? BigInt(parsed.data.epoch) : group.epoch;
    // Each moves only forward, whatever order two reports of one device arrive in
    await prisma.e2eeGroupMember.updateMany({ where: { groupId, deviceId, cursorSeq: { lt: seq } }, data: { cursorSeq: seq } });
    await prisma.e2eeGroupMember.updateMany({ where: { groupId, deviceId, cursorEpoch: { lt: epoch } }, data: { cursorEpoch: epoch } });
    return NextResponse.json({ seq: num(seq), epoch: num(epoch) });
  } catch (error) {
    return serverError("PUT /api/e2ee/groups/[groupId]/cursor", error);
  }
}));
