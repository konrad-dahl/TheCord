import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { publishToUsers } from "@/lib/realtime/direct";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { mayJoinDirect } from "@/lib/e2ee-server/direct";
import { groupAdmins, isAdminRole, peopleWithoutSeat, qualifying, roleInGroup } from "@/lib/e2ee-server/removal";
import { closedAnswer, staleAnswer } from "@/lib/e2ee-server/stale";
import { commitSchema } from "@/lib/e2ee-server/schemas";
import { commitPage } from "@/lib/e2ee-server/commit-page";
import { COMMIT_PAGE_MAX, COMMIT_RATE, MAX_GROUP_DEVICES, MAX_WELCOMES_PER_DEVICE } from "@/lib/e2ee-server/limits";
import { chargeStorage, storageRoom } from "@/lib/e2ee-server/storage";
import { groupFor, invalid, limited, liveDevice, notFound, num, queryInt, Refused, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ groupId: string }>;
}

/** No seat for the devices a commit adds. The code tells the client apart from a lost epoch, which it would try again. */
const full = (error: string) => NextResponse.json({ error, code: "group_full" }, { status: 409 });

/**
 * GET /api/e2ee/groups/[groupId]/commits?after=<epoch>&limit=<n>
 * The commits made in epoch `after` and later (default 0), in order, for a person with a device in the group:
 * { epoch, commits: [{ epoch, commit, createdAt }], hasMore }. `epoch` is the group's epoch now. A page is cut by the number
 * of commits and by their bytes (commit-page.ts).
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { groupId } = await context.params;
    const url = new URL(req.url);
    const after = queryInt(url, "after", 0, Number.MAX_SAFE_INTEGER);
    const limit = queryInt(url, "limit", COMMIT_PAGE_MAX, COMMIT_PAGE_MAX);
    if (after === null || limit === null || limit < 1) return refuse("Invalid query", 400);
    const group = await groupFor(user.id, groupId);
    if (!group) return notFound("Group not found");

    const { rows, hasMore } = await commitPage(groupId, BigInt(after), limit);
    return NextResponse.json({
      epoch: num(group.epoch),
      commits: rows.map((r) => ({ epoch: num(r.epoch), commit: encodeBytes(r.commit), createdAt: r.createdAt.toISOString() })),
      hasMore,
    });
  } catch (error) {
    return serverError("GET /api/e2ee/groups/[groupId]/commits", error);
  }
});

/**
 * POST /api/e2ee/groups/[groupId]/commits { deviceId, epoch, commit, welcome, adds: [{ deviceId }], removes: [deviceId] }
 * Stores a commit made in `epoch` and moves the group to epoch + 1, only if the group is still in `epoch`: the update is
 * `WHERE epoch = <epoch>`, so of two commits made in one epoch exactly one is stored and the other gets 409 { epoch } and
 * must fetch what happened and make its commit again. In the same transaction the devices in `adds` join the group's list
 * (each gets its welcome, and a pending join of its is closed) and the devices in `removes` leave it, with their waiting
 * welcomes. A device may be added only if its person is a member of the group's server (a group with no server takes only
 * the caller's own devices, and one bound to a direct conversation also the devices of the other person of it). A group of a
 * private channel takes only the devices of people listed on the channel, so an owner or a moderator who is not listed is not
 * in it and cannot be added to it by anyone but the listing itself.
 * The server cannot read `commit`, and one that no device can apply stops the group, so in a group of a server who may commit
 * at all is decided from the person's role at the time of the request (403 otherwise). An owner or a moderator of the server
 * commits anything the rules above allow. Anyone else commits only a removal that is owed: `adds` empty, `removes` not empty,
 * and nobody removed still qualifying for the group (removal.ts). A member's new device asks to be added (`pending-joins`) and
 * an admin's device admits it; only when no admin has a device in the group does a member add their own. In a group with no
 * server a person adds and removes as the first paragraph says, and removes another person's device only when that person no
 * longer qualifies.
 * In a group of a server a second or later device of a person is added only while the group keeps a seat for everyone who
 * qualifies and has no device in it: 409 `group_full`, as a commit that would pass MAX_GROUP_DEVICES is.
 * A group that was closed (its channel made public, or restarted by the owner) takes nothing: 409 `group_closed`.
 * A commit made in an epoch the group has left is 409 `epoch_stale` with the commits to apply (see stale.ts).
 * Answers 201 { epoch: <the new epoch> }. Every stored commit is told to the people with a device in the group on their own
 * stream (`e2ee.epoch`, the group's id and the new epoch), not to one who no longer qualifies. When devices were added to the group of a whole server, their people are told on their own
 * stream (`e2ee.join.admitted`, the server's id only) once the commit is stored.
 *
 * `welcome` is one message for every device in `adds`, and is sent only when `adds` is not empty; it is stored once per device.
 * What is stored counts against the sender's day (429 `storage_budget`), and a commit that adds devices is refused while the database or
 * the disk is nearly full (507 `storage_full`). One that adds nobody is never refused for room and has a count of its own (storage.ts).
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("commit", user.id, COMMIT_RATE);
    if (slow) return slow;

    const { groupId } = await context.params;
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = commitSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    const { deviceId, epoch, commit, welcome, adds, removes } = parsed.data;

    const group = await groupFor(user.id, groupId);
    if (!group) return notFound("Group not found");
    if (!(await liveDevice(user.id, deviceId)) || !(await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId } }))) {
      return refuse("That device is not in the group", 403);
    }
    const addIds = adds.map((a) => a.deviceId);
    if (new Set(addIds).size !== addIds.length || new Set(removes).size !== removes.length || addIds.some((id) => removes.includes(id))) {
      return refuse("A device is named twice", 400);
    }
    if (group.closedAt) return closedAnswer();
    if (BigInt(epoch) !== group.epoch) return staleAnswer(groupId, epoch, group.epoch);

    // Who may be added and who may be removed, decided before the epoch is taken
    const role = group.serverId ? await roleInGroup(group, user.id) : null;
    const admin = role !== null && isAdminRole(role);
    const incoming = addIds.length ? await prisma.e2eeDevice.findMany({ where: { id: { in: addIds }, revokedAt: null } }) : [];
    if (incoming.length !== addIds.length) return refuse("A device to add does not exist or is revoked", 400);
    if (group.serverId) {
      // A group of a server: its members, or the people listed on the channel it is the readers of
      const fit = await qualifying(prisma, group, incoming.map((d) => d.userId));
      for (const device of incoming) {
        if (!fit.has(device.userId)) return refuse("A device to add belongs to someone who may not join this group", 403);
        if (device.userId !== user.id && !admin) return refuse("Only the owner or a moderator of the server adds someone else's device", 403);
      }
    } else {
      for (const device of incoming) {
        const allowed = device.userId === user.id ? {} : await mayJoinDirect(groupId, user.id, device.userId);
        if (!allowed) return refuse("A device to add belongs to someone who may not join this group", 403);
      }
    }
    if (removes.length > 0) {
      const leaving = await prisma.e2eeGroupMember.findMany({ where: { groupId, deviceId: { in: removes } } });
      if (leaving.length !== removes.length) return refuse("A device to remove is not in the group", 400);
      const others = leaving.filter((row) => row.userId !== user.id).map((row) => row.userId);
      if (others.length > 0 && !admin) {
        // A group with no server has no such rule: everyone qualifies for it
        const fit = await qualifying(prisma, group, others);
        if (others.some((id) => fit.has(id))) return refuse("Only the owner or a moderator of the server removes someone else's device", 403);
      }
    }
    if (group.serverId && !admin) {
      // The two commits left to a member. `removes` holds no device of a person who qualifies but the caller's own, checked above
      const owed = adds.length === 0 && removes.length > 0 && !(await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId: { in: removes }, userId: user.id } }));
      const ownWithNoAdmin = adds.length > 0 && removes.length === 0 && incoming.every((d) => d.userId === user.id) && (await groupAdmins(group)).length === 0;
      if (!owed && !ownWithNoAdmin) return refuse("Only the owner or a moderator of the server commits this change", 403);
    }

    // Asked before the epoch is taken. Taking somebody out has to work with a full disk too, so a commit that adds nobody is not asked
    const noRoom = incoming.length > 0 ? await storageRoom() : null;
    if (noRoom) return noRoom;

    try {
      await prisma.$transaction(async (tx) => {
        // The compare-and-swap: the epoch moves only if it is still the one the sender saw. The row is locked from here on.
        const moved = await tx.e2eeGroup.updateMany({ where: { id: groupId, epoch: BigInt(epoch), closedAt: null }, data: { epoch: { increment: 1 } } });
        if (moved.count !== 1) {
          const now = await tx.e2eeGroup.findUnique({ where: { id: groupId } });
          throw new Refused(now?.closedAt ? closedAnswer() : await staleAnswer(groupId, epoch, now?.epoch ?? epoch));
        }
        const next = BigInt(epoch) + BigInt(1);

        await tx.e2eeCommit.create({ data: { groupId, epoch: BigInt(epoch), commit } });
        if (removes.length > 0) {
          await tx.e2eeGroupMember.deleteMany({ where: { groupId, deviceId: { in: removes } } });
          await tx.e2eeWelcome.deleteMany({ where: { groupId, deviceId: { in: removes } } });
        }
        if (incoming.length > 0) {
          const already = await tx.e2eeGroupMember.count({ where: { groupId, deviceId: { in: addIds } } });
          if (already > 0) throw new Refused(refuse("A device to add is already in the group", 409));
          const size = await tx.e2eeGroupMember.count({ where: { groupId } });
          if (size + incoming.length > MAX_GROUP_DEVICES) throw new Refused(full(`A group holds at most ${MAX_GROUP_DEVICES} devices`));
          if (group.serverId) {
            // Read after the removals above, under the same lock
            const seated = new Set((await tx.e2eeGroupMember.findMany({ where: { groupId }, select: { userId: true } })).map((row) => row.userId));
            let further = false;
            for (const device of incoming) {
              if (seated.has(device.userId)) further = true;
              seated.add(device.userId);
            }
            if (further && size + incoming.length + (await peopleWithoutSeat(tx, group, seated)) > MAX_GROUP_DEVICES) {
              throw new Refused(full("The seats left in this group are kept for members who have no device in it"));
            }
          }
          // A device that joins now can read nothing already stored, so it starts past all of it (the row is locked: none arrives meanwhile)
          const newest = (await tx.e2eeGroup.findUnique({ where: { id: groupId } }))!.nextSeq;
          for (const device of incoming) {
            const waiting = await tx.e2eeWelcome.count({ where: { deviceId: device.id } });
            if (waiting >= MAX_WELCOMES_PER_DEVICE) throw new Refused(refuse("A device to add has too many welcomes waiting", 409));
            await tx.e2eeGroupMember.create({ data: { groupId, deviceId: device.id, userId: device.userId, addedEpoch: next, cursorSeq: newest } });
            // The schema holds the welcome to be present whenever a device is added, so this is never empty here
            await tx.e2eeWelcome.create({ data: { groupId, deviceId: device.id, epoch: next, welcome: welcome! } });
          }
          await tx.e2eePendingJoin.deleteMany({ where: { groupId, deviceId: { in: addIds } } });
        }
        // Last, and in here: over the budget all of the above is undone, the new epoch with it
        await chargeStorage(tx, user.id, commit.length + (welcome?.length ?? 0) * incoming.length, incoming.length > 0 ? "stored" : "removal");
      });
    } catch (error) {
      if (error instanceof Refused) return error.response;
      throw error;
    }
    // Everyone who reads the group is told that it moved, so keys taken from the old epoch are replaced. The commit is stored
    // whatever happens here, so a failure is logged and the answer stays 201
    try {
      const seated = await prisma.e2eeGroupMember.findMany({ where: { groupId }, select: { userId: true } });
      const fit = await qualifying(prisma, group, seated.map((row) => row.userId));
      publishToUsers([...fit.keys()], { type: "e2ee.epoch", groupId, epoch: epoch + 1 });
    } catch (error) {
      console.error("Failed to announce a commit:", error);
    }
    // The people whose devices were just added are told, so a page that waits to be added opens without a reload: the server's id and nothing else
    if (group.serverId && !group.channelId && incoming.length > 0) {
      publishToUsers(incoming.map((d) => d.userId), { type: "e2ee.join.admitted", serverId: group.serverId });
    }
    return NextResponse.json({ epoch: epoch + 1 }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/groups/[groupId]/commits", error);
  }
}));
