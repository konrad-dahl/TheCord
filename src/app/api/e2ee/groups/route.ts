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
import { unfinishedFor } from "@/lib/e2ee-server/unfinished";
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

/** The open group of a channel, or of a whole server (the one that belongs to no channel), or null. */
function standingGroup(serverId: string, channelId: string | null, db: Pick<typeof prisma, "e2eeGroup"> = prisma) {
  return db.e2eeGroup.findFirst({ where: channelId ? { channelId, closedAt: null } : { serverId, channelId: null, closedAt: null } });
}

/** The 409 that names the group standing where one was asked for. */
const taken = (channelId: string | null, groupId: string) =>
  NextResponse.json({ error: channelId ? "The channel has a group already" : "The server has a group already", groupId }, { status: 409 });

/**
 * POST /api/e2ee/groups { deviceId, serverId?, channelId?, groupId?, replaces? }
 * Makes a group in epoch 0 with the caller's device as its only member. With a `serverId` the caller must be an owner or a moderator
 * of that server, and the group is for its members only; it carries the messages of the server's public channels, and a server has one
 * open group of its own (409 `{ groupId }` when it has one already). A group that takes the place of one the owner restarted
 * numbers its messages from where that one stopped. With a `channelId` as well it is the group of that private channel, for the people
 * listed on it: the caller must be listed, and an owner or a moderator of the server (the admins make the groups), and a channel has
 * one open group (409 `{ groupId }` when it has one already; a channel that is not private has none, 404). A device is in at most MAX_GROUPS_PER_DEVICE groups. Answers 201
 * { groupId, serverId, epoch: 0 }.
 * A device may choose the id of a server's group (`groupId`) and write it down before it asks, so asking again finishes the same
 * group: 200 when the group of that id stands and may be finished by this device. `replaces` names a standing group this device
 * does not hold; it is deleted and a new one made in its place. Both only where nobody finished the group (unfinished.ts), for the
 * account that made it; anything else is the 409 above.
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
    const { deviceId, serverId = null, channelId = null, groupId, replaces } = parsed.data;

    if (!(await liveDevice(user.id, deviceId))) return notFound("Device not found");
    if (serverId && !(await isServerMember(user.id, serverId))) return notFound("Server not found");
    if (serverId && !channelId) {
      // The group of a whole server is made by an owner or a moderator: the admins are who commit the people in
      const role = await roleInGroup({ id: "", serverId, channelId: null }, user.id);
      if (role === null || !isAdminRole(role)) return refuse("Only the owner or a moderator of the server makes the group of the server", 403);
    }
    if (channelId) {
      if (!serverId) return refuse("A channel's group needs its server", 400);
      const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId, isPrivate: true }, select: { id: true } });
      if (!channel) return notFound("Channel not found");
      const role = await roleInGroup({ id: "", serverId, channelId }, user.id);
      if (role === null) return notFound("Channel not found");
      if (!isAdminRole(role)) return refuse("Only the owner or a moderator of the server makes the group of a channel", 403);
    }
    // The group of the whole server carries the messages of its public channels: a server has one open group of its own, as a
    // channel does. It gives way only to the device that names it, when nobody finished it
    const standing = serverId ? await standingGroup(serverId, channelId) : null;
    if (standing) {
      const named = standing.id === groupId || standing.id === replaces;
      if (!named || !(await unfinishedFor(prisma, standing, user.id, deviceId))) return taken(channelId, standing.id);
      // This device's own earlier try: it is in the group already, and only has to store it
      if (standing.id === groupId && (await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId } }))) {
        return NextResponse.json({ groupId, serverId: standing.serverId, channelId: standing.channelId, epoch: 0 });
      }
    }
    if ((await prisma.e2eeGroupMember.count({ where: { deviceId } })) >= MAX_GROUPS_PER_DEVICE) {
      return refuse(`A device can be in at most ${MAX_GROUPS_PER_DEVICE} groups`, 409);
    }

    let group;
    try {
      group = await prisma.$transaction(async (tx) => {
        if (serverId) {
          // Looked at again inside the transaction; the unique index of the migration is what holds when two run at once
          const raced = await standingGroup(serverId, channelId, tx);
          if (raced && raced.id !== standing?.id) throw new Refused(taken(channelId, raced.id));
        }
        if (standing) {
          // Deleted only as it was judged above: a commit, a message or the first device's word that it stored it keeps it
          const gone = await tx.e2eeGroup.deleteMany({ where: { id: standing.id, epoch: BigInt(0), nextSeq: standing.firstSeq, unstoredById: standing.unstoredById } });
          if (gone.count !== 1) throw new Refused(taken(channelId, standing.id));
        }
        // Devices keep the messages of a restarted group by their numbers, so the new group's numbers go on from them
        const restarted = serverId
          ? await tx.e2eeGroup.findFirst({
              where: { ...(channelId ? { closedChannelId: channelId } : { serverId, channelId: null, closedChannelId: null }), restartedAt: { not: null } },
              orderBy: { nextSeq: "desc" },
            })
          : null;
        const from = restarted?.nextSeq ?? BigInt(0);
        const made = await tx.e2eeGroup.create({ data: { serverId, channelId, firstSeq: from, nextSeq: from, ...(groupId ? { id: groupId, unstoredById: user.id } : {}) } });
        await tx.e2eeGroupMember.create({ data: { groupId: made.id, deviceId, userId: user.id, addedEpoch: BigInt(0) } });
        return made;
      });
    } catch (error) {
      if (error instanceof Refused) return error.response;
      if (isUniqueViolation(error)) {
        // Two devices made the group of one channel (or of the whole server) at once: the unique index lets one win
        const winner = serverId ? await standingGroup(serverId, channelId) : null;
        if (winner) return taken(channelId, winner.id);
        if (groupId) return refuse("That id is taken", 409);
      }
      throw error;
    }
    return NextResponse.json({ groupId: group.id, serverId: group.serverId, channelId: group.channelId, epoch: 0 }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/groups", error);
  }
});
