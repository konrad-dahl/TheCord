import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { MESSAGE_RATE } from "@/lib/limits";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { sendMessageSchema } from "@/lib/e2ee-server/schemas";
import { MESSAGE_PAGE_DEFAULT, MESSAGE_PAGE_MAX } from "@/lib/e2ee-server/limits";
import { publishToUsers } from "@/lib/realtime/direct";
import { mayMessageInGroup } from "@/lib/e2ee-server/direct";
import { announceToClosedBrowsers } from "@/lib/e2ee-server/push";
import { qualifying } from "@/lib/e2ee-server/removal";
import { closedAnswer, staleAnswer } from "@/lib/e2ee-server/stale";
import { timeoutRefusal } from "@/lib/moderation-db";
import { canPost } from "@/lib/rbac";
import { chargeStorage, storageRoom } from "@/lib/e2ee-server/storage";
import { groupFor, invalid, isUniqueViolation, limited, liveDevice, notFound, num, queryInt, Refused, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ groupId: string }>;
}

/**
 * GET /api/e2ee/groups/[groupId]/messages?after=<seq>&limit=<n>
 * The stored messages after number `after` (default 0), oldest first, for a person with a device in the group:
 * { epoch, messages: [{ id, seq, epoch, ciphertext, createdAt }], hasMore }. The server cannot read `ciphertext` and keeps no
 * sender, no kind and no text with it. The outer `epoch` is the group's epoch now: a device asks for commits only when it is
 * past its own.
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
    const limit = queryInt(url, "limit", MESSAGE_PAGE_DEFAULT, MESSAGE_PAGE_MAX);
    if (after === null || limit === null || limit < 1) return refuse("Invalid query", 400);
    const group = await groupFor(user.id, groupId);
    if (!group) return notFound("Group not found");

    const rows = await prisma.e2eeMessage.findMany({ where: { groupId, seq: { gt: BigInt(after) } }, orderBy: { seq: "asc" }, take: limit + 1 });
    return NextResponse.json({
      epoch: num(group.epoch),
      messages: rows.slice(0, limit).map((r) => ({ id: r.id, seq: num(r.seq), epoch: num(r.epoch), ciphertext: encodeBytes(r.ciphertext), createdAt: r.createdAt.toISOString() })),
      hasMore: rows.length > limit,
    });
  } catch (error) {
    return serverError("GET /api/e2ee/groups/[groupId]/messages", error);
  }
});

/**
 * POST /api/e2ee/groups/[groupId]/messages { deviceId, epoch, clientId, ciphertext }
 * Stores one encrypted message and gives it the next number in the group. `epoch` is the epoch it was encrypted in: when the
 * group has moved on, 409 `epoch_stale` { epoch, commits } and the sender encrypts again in the new one. `clientId` makes sending idempotent: the
 * same id again answers 200 with the stored message and stores nothing. Answers 201 { id, seq, epoch, createdAt }; `createdAt` is the time
 * every device shows for the message.
 * A group of a server is under the rules for posting there: a guest of a read-only server gets 403, and so does a person who
 * is timed out (`error: "timed_out"` with `until` and `reason`). The server cannot tell what a ciphertext is, so this holds for
 * everything sent to the group: an edit, a delete, a reaction and the messages a client sends by itself (its build, a name key).
 * What is stored counts against the sender's day (429 `storage_budget`), and nothing is taken while the database or the disk is nearly full
 * (507 `storage_full`): see storage.ts.
 * `notify` (optional) names the people to alert with a push to a closed browser; it is not stored (see push.ts).
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("message", user.id, MESSAGE_RATE);
    if (slow) return slow;

    const { groupId } = await context.params;
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = sendMessageSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    const { deviceId, epoch, clientId, ciphertext, notify } = parsed.data;

    const group = await groupFor(user.id, groupId);
    if (!group) return notFound("Group not found");
    if (group.closedAt) return closedAnswer();
    if (!(await liveDevice(user.id, deviceId)) || !(await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId } }))) {
      return refuse("That device is not in the group", 403);
    }
    const answerWithStored = async () => {
      const stored = await prisma.e2eeMessage.findFirst({ where: { groupId, clientId } });
      return stored ? NextResponse.json({ id: stored.id, seq: num(stored.seq), epoch: num(stored.epoch), createdAt: stored.createdAt.toISOString() }) : null;
    };
    const again = await answerWithStored();
    if (again) return again;

    // Asked after the look for a stored copy: saying again what was stored while the person could post stores nothing
    // A group of a direct conversation takes a message only while the two may message each other (a block ends it)
    if (!(await mayMessageInGroup(groupId, user.id))) return refuse("You cannot message this person", 403);
    if (group.serverId) {
      if (!(await canPost(user.id, group.serverId))) return refuse("You do not have permission to post in this server", 403);
      const timedOut = await timeoutRefusal(user.id, group.serverId);
      if (timedOut) return timedOut;
    }
    const noRoom = await storageRoom();
    if (noRoom) return noRoom;

    try {
      const stored = await prisma.$transaction(async (tx) => {
        // The number is taken only while the group is in the sender's epoch; the update locks the row, so numbers are never given twice
        const taken = await tx.e2eeGroup.updateMany({ where: { id: groupId, epoch: BigInt(epoch), closedAt: null }, data: { nextSeq: { increment: 1 } } });
        if (taken.count !== 1) {
          const now = await tx.e2eeGroup.findUnique({ where: { id: groupId } });
          throw new Refused(now?.closedAt ? closedAnswer() : await staleAnswer(groupId, epoch, now?.epoch ?? epoch));
        }
        const group = await tx.e2eeGroup.findUnique({ where: { id: groupId } });
        const message = await tx.e2eeMessage.create({ data: { groupId, seq: group!.nextSeq, epoch: BigInt(epoch), clientId, ciphertext } });
        // Last, and in here: over the budget the message and its number are undone
        await chargeStorage(tx, user.id, ciphertext.length);
        return message;
      });
      // Told to every person with a device in the group, with the ciphertext, so a device that is up to date asks for nothing
      // (not to a person the group still holds a device of but who no longer qualifies: the server has cut them off, see removal.ts)
      const people = await prisma.e2eeGroupMember.findMany({ where: { groupId }, select: { userId: true } });
      const fit = await qualifying(prisma, group, people.map((p) => p.userId));
      const readers = people.map((p) => p.userId).filter((id) => fit.has(id));
      publishToUsers(readers, { type: "e2ee.message", groupId, seq: num(stored.seq), epoch: num(stored.epoch), ciphertext: encodeBytes(stored.ciphertext), createdAt: stored.createdAt.toISOString() });
      // A person with TheCord closed is told by Web Push, the same two words for everyone; only the people the sender's device named
      announceToClosedBrowsers({ group, senderId: user.id, notify: notify ?? [], readers: new Set(readers) });
      return NextResponse.json({ id: stored.id, seq: num(stored.seq), epoch: num(stored.epoch), createdAt: stored.createdAt.toISOString() }, { status: 201 });
    } catch (error) {
      if (error instanceof Refused) return error.response;
      if (isUniqueViolation(error)) {
        const raced = await answerWithStored();
        if (raced) return raced;
      }
      throw error;
    }
  } catch (error) {
    return serverError("POST /api/e2ee/groups/[groupId]/messages", error);
  }
}));
