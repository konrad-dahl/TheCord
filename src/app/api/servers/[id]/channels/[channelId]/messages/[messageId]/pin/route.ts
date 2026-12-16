import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { channelAudience, findReadableChannel } from "@/lib/channel-access";
import { publish } from "@/lib/realtime/bus";
import { messageWithAuthor, toRealtimeMessage } from "@/lib/realtime/message";
import { writeAudit } from "@/lib/moderation-db";
import { frozenRefusal } from "@/lib/legacy-cutover";
import { PIN_LIMIT, PinLimitError, PinTargetGoneError, canPinMessages, hasRoomForPin } from "@/lib/pins";
import { guardMutation } from "@/lib/same-origin";

type Context = { params: Promise<{ id: string; channelId: string; messageId: string }> };

/**
 * What both verbs share: who is asking, and the message they ask about. A refusal comes back as the answer to send.
 * Authorization: owner and moderators. A guest is 403, a person outside the server 403, and a channel the person may not
 * read (a private one they are not on) 404, as for a channel that does not exist.
 */
async function resolve(user: { id: string } | null, context: Context) {
  const { id: serverId, channelId, messageId } = await context.params;

  if (!user) return { ok: false as const, answer: NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 }) };

  const member = await getServerMember(user.id, serverId);
  if (!member) return { ok: false as const, answer: NextResponse.json({ error: "You are not a member of this server" }, { status: 403 }) };

  if (!(await findReadableChannel(user.id, serverId, channelId))) {
    return { ok: false as const, answer: NextResponse.json({ error: "Channel not found" }, { status: 404 }) };
  }
  if (!canPinMessages(member.role)) {
    return { ok: false as const, answer: NextResponse.json({ error: "Forbidden: Only the owner and moderators pin messages" }, { status: 403 }) };
  }

  const message = await prisma.message.findFirst({ where: { id: messageId, channelId, serverId }, select: { id: true, authorUserId: true, pinnedAt: true } });
  if (!message) return { ok: false as const, answer: NextResponse.json({ error: "Message not found" }, { status: 404 }) };

  return { ok: true as const, serverId, channelId, messageId, actor: user, message };
}

/** The message as the clients see it, after the change. */
async function wireOf(messageId: string) {
  const row = await prisma.message.findUnique({ where: { id: messageId }, include: messageWithAuthor });
  return row ? toRealtimeMessage(row) : null;
}

/**
 * PUT /api/servers/[id]/channels/[channelId]/messages/[messageId]/pin
 * Pin a message to its channel. At most PIN_LIMIT per channel: one more answers 409 `pin_limit`. The count and the write
 * run in one transaction under a lock on the channel's row, so two pins that overlap cannot both take the last place. The
 * pin and its PIN audit entry are written together; pinning a message that is already pinned changes nothing and writes
 * nothing. Publishes `message.pinned` to the channel's audience. Returns `{ message }`.
 */
export const PUT = guardMutation(withStorableParams(async function PUT(request: NextRequest, context: Context) {
  try {
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    const found = await resolve(user, context);
    if (!found.ok) return found.answer;
    const { serverId, channelId, messageId, actor, message } = found;

    // A server that is switched to end-to-end encryption keeps its plaintext history read-only: nothing new is pinned in it
    const frozen = await frozenRefusal(serverId);
    if (frozen) return frozen;

    let changed = false;
    try {
      await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        // The channel row is the lock: a second pin in this channel waits here until the first has committed and then counts
        await tx.$queryRaw`SELECT "id" FROM "Channel" WHERE "id" = ${channelId} FOR UPDATE`;
        const current = await tx.message.findFirst({ where: { id: messageId, channelId }, select: { pinnedAt: true } });
        if (!current) throw new PinTargetGoneError();
        if (current.pinnedAt) return;
        const pinned = await tx.message.count({ where: { channelId, pinnedAt: { not: null } } });
        if (!hasRoomForPin(pinned)) throw new PinLimitError();
        await tx.message.updateMany({ where: { id: messageId, channelId, pinnedAt: null }, data: { pinnedAt: new Date() } });
        await writeAudit(tx, { serverId, action: "PIN", actorId: actor.id, targetId: message.authorUserId });
        changed = true;
      });
    } catch (error) {
      if (error instanceof PinLimitError) {
        return NextResponse.json({ error: "pin_limit", limit: PIN_LIMIT }, { status: 409 });
      }
      if (error instanceof PinTargetGoneError) return NextResponse.json({ error: "Message not found" }, { status: 404 });
      throw error;
    }

    const wire = await wireOf(messageId);
    if (!wire) return NextResponse.json({ error: "Message not found" }, { status: 404 });
    if (changed) publish(serverId, { type: "message.pinned", message: wire, audience: await channelAudience(channelId) });
    return NextResponse.json({ message: wire });
  } catch (error) {
    console.error("PUT /api/servers/[id]/channels/[channelId]/messages/[messageId]/pin error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));

/**
 * DELETE /api/servers/[id]/channels/[channelId]/messages/[messageId]/pin
 * Take the pin off a message. The change and its UNPIN audit entry are written together; a message that is not pinned
 * changes nothing and writes nothing. Publishes `message.unpinned`. Returns `{ message }`.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(request: NextRequest, context: Context) {
  try {
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    const found = await resolve(user, context);
    if (!found.ok) return found.answer;
    const { serverId, channelId, messageId, actor, message } = found;

    let changed = false;
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const flipped = await tx.message.updateMany({ where: { id: messageId, channelId, pinnedAt: { not: null } }, data: { pinnedAt: null } });
      if (flipped.count === 0) return;
      await writeAudit(tx, { serverId, action: "UNPIN", actorId: actor.id, targetId: message.authorUserId });
      changed = true;
    });

    const wire = await wireOf(messageId);
    if (!wire) return NextResponse.json({ error: "Message not found" }, { status: 404 });
    if (changed) publish(serverId, { type: "message.unpinned", message: wire, audience: await channelAudience(channelId) });
    return NextResponse.json({ message: wire });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/channels/[channelId]/messages/[messageId]/pin error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
