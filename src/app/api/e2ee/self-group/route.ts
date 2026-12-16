import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { uuidSchema } from "@/lib/e2ee-server/schemas";
import { WRITE_RATE } from "@/lib/e2ee-server/limits";
import { invalid, isUniqueViolation, limited, liveDevice, notFound, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

const bindSchema = z.strictObject({ groupId: uuidSchema, deviceId: uuidSchema });

/** GET /api/e2ee/self-group — `{ groupId }`: the group of the caller's own devices (where their read markers live), or null. */
export async function GET() {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const row = await prisma.e2eeSelfGroup.findUnique({ where: { userId: user.id } });
    return NextResponse.json({ groupId: row?.groupId ?? null });
  } catch (error) {
    return serverError("GET /api/e2ee/self-group", error);
  }
}

/**
 * PUT /api/e2ee/self-group { groupId, deviceId }
 * Records the group of the caller's own devices, once. It must belong to no server and hold the caller's device, and every
 * device in it must be the caller's (the server can check that much: a group with another person's device in it is no self
 * group). Another one already standing answers 409 `{ groupId }` and the caller joins that one. 201 when stored, 200 for the same again.
 */
export const PUT = guardMutation(async function PUT(req: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("self-group", user.id, WRITE_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = bindSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    const { groupId, deviceId } = parsed.data;

    const standing = await prisma.e2eeSelfGroup.findUnique({ where: { userId: user.id } });
    if (standing) {
      if (standing.groupId === groupId) return NextResponse.json({ groupId });
      return NextResponse.json({ error: "A group of your own devices exists already", groupId: standing.groupId }, { status: 409 });
    }
    const group = await prisma.e2eeGroup.findUnique({ where: { id: groupId } });
    if (!group || group.serverId) return notFound("Group not found");
    if (!(await liveDevice(user.id, deviceId)) || !(await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId } }))) {
      return refuse("That device is not in the group", 403);
    }
    const members = await prisma.e2eeGroupMember.findMany({ where: { groupId } });
    if (members.some((m) => m.userId !== user.id)) return refuse("A group of your own devices holds only your devices", 403);

    try {
      await prisma.e2eeSelfGroup.create({ data: { userId: user.id, groupId } });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await prisma.e2eeSelfGroup.findUnique({ where: { userId: user.id } });
      if (raced?.groupId === groupId) return NextResponse.json({ groupId });
      return NextResponse.json({ error: "A group of your own devices exists already", groupId: raced?.groupId ?? null }, { status: 409 });
    }
    return NextResponse.json({ groupId }, { status: 201 });
  } catch (error) {
    return serverError("PUT /api/e2ee/self-group", error);
  }
});
