import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { createGroupSchema, uuidSchema } from "@/lib/e2ee-server/schemas";
import { MAX_GROUPS_PER_DEVICE, WRITE_RATE } from "@/lib/e2ee-server/limits";
import { isAdminRole, roleInGroup } from "@/lib/e2ee-server/removal";
import { invalid, isServerMember, isUniqueViolation, limited, liveDevice, notFound, num, Refused, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

/**
 * GET /api/e2ee/groups?deviceId=<id>
 * The groups one of the caller's devices is in: { groups: [{ groupId, serverId, channelId, epoch }] }. A group of a server the
 * caller has left, or of a private channel they are no longer listed on, is left out (see removal.ts).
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
    const fit: typeof groups = [];
    for (const g of groups) if (!g.closedAt && (!g.serverId || (await roleInGroup(g, user.id)) !== null)) fit.push(g);
    return NextResponse.json({ groups: fit.map((g) => ({ groupId: g.id, serverId: g.serverId, channelId: g.channelId, epoch: num(g.epoch) })) });
  } catch (error) {
    return serverError("GET /api/e2ee/groups", error);
  }
}

/** The id of the open group of a whole server (the one that belongs to no channel), or null. */
async function openServerGroup(serverId: string): Promise<string | null> {
  return (await prisma.e2eeGroup.findFirst({ where: { serverId, channelId: null, closedAt: null }, select: { id: true } }))?.id ?? null;
}

/**
 * POST /api/e2ee/groups { deviceId, serverId? }
 * Makes a group in epoch 0 with the caller's device as its only member. With a `serverId` the caller must be an owner or a moderator
 * of that server, and the group is for its members only; it carries the messages of the server's public channels, and a server has one
 * open group of its own (409 `{ groupId }` when it has one already). With a `channelId` as well it is the group of that private channel, for the people
 * listed on it: the caller must be listed, and an owner or a moderator of the server (the admins make the groups), and a channel has
 * one open group (409 `{ groupId }` when it has one already; a channel that is not private has none, 404). A device is in at most MAX_GROUPS_PER_DEVICE groups. Answers 201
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
    const { deviceId, serverId = null, channelId = null } = parsed.data;

    if (!(await liveDevice(user.id, deviceId))) return notFound("Device not found");
    if (serverId && !(await isServerMember(user.id, serverId))) return notFound("Server not found");
    if (serverId && !channelId) {
      // The group of a whole server is made by an owner or a moderator: the admins are who commit the people in
      const role = await roleInGroup({ id: "", serverId, channelId: null }, user.id);
      if (role === null || !isAdminRole(role)) return refuse("Only the owner or a moderator of the server makes the group of the server", 403);
      // The group of the whole server carries the messages of its public channels: a server has one open group of its own
      const standing = await openServerGroup(serverId);
      if (standing) return NextResponse.json({ error: "The server has a group already", groupId: standing }, { status: 409 });
    }
    if (channelId) {
      if (!serverId) return refuse("A channel's group needs its server", 400);
      const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId, isPrivate: true }, select: { id: true } });
      if (!channel) return notFound("Channel not found");
      const role = await roleInGroup({ id: "", serverId, channelId }, user.id);
      if (role === null) return notFound("Channel not found");
      if (!isAdminRole(role)) return refuse("Only the owner or a moderator of the server makes the group of a channel", 403);
      const existing = await prisma.e2eeGroup.findFirst({ where: { channelId, closedAt: null }, select: { id: true } });
      if (existing) return NextResponse.json({ error: "The channel has a group already", groupId: existing.id }, { status: 409 });
    }
    if ((await prisma.e2eeGroupMember.count({ where: { deviceId } })) >= MAX_GROUPS_PER_DEVICE) {
      return refuse(`A device can be in at most ${MAX_GROUPS_PER_DEVICE} groups`, 409);
    }

    let group;
    try {
      group = await prisma.$transaction(async (tx) => {
        // Looked at again inside the transaction; the partial unique index of the migration is what holds when two run at once
        if (serverId && !channelId) {
          const raced = await tx.e2eeGroup.findFirst({ where: { serverId, channelId: null, closedAt: null }, select: { id: true } });
          if (raced) throw new Refused(NextResponse.json({ error: "The server has a group already", groupId: raced.id }, { status: 409 }));
        }
        const made = await tx.e2eeGroup.create({ data: { serverId, channelId } });
        await tx.e2eeGroupMember.create({ data: { groupId: made.id, deviceId, userId: user.id, addedEpoch: BigInt(0) } });
        return made;
      });
    } catch (error) {
      if (error instanceof Refused) return error.response;
      // Two devices made the group of one channel (or of the whole server) at once: the unique index lets one win
      if (serverId && !channelId && isUniqueViolation(error)) {
        const standing = await openServerGroup(serverId);
        if (standing) return NextResponse.json({ error: "The server has a group already", groupId: standing }, { status: 409 });
      }
      if (channelId && isUniqueViolation(error)) {
        const existing = await prisma.e2eeGroup.findFirst({ where: { channelId, closedAt: null }, select: { id: true } });
        if (existing) return NextResponse.json({ error: "The channel has a group already", groupId: existing.id }, { status: 409 });
      }
      throw error;
    }
    return NextResponse.json({ groupId: group.id, serverId: group.serverId, channelId: group.channelId, epoch: 0 }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/groups", error);
  }
});
