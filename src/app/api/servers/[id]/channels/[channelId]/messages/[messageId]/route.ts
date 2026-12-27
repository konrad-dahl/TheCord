import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { plaintextRefused } from "@/lib/e2ee-server/flag";
import { prisma } from "@/lib/prisma";
import { canPost, getMessageRemoval } from "@/lib/rbac";
import { channelAudience, findReadableChannel } from "@/lib/channel-access";
import { canEditMessage } from "@/lib/rbac-message-edit";
import { publish } from "@/lib/realtime/bus";
import { messageWithAuthor, toRealtimeMessage } from "@/lib/realtime/message";
import { keepMemberMentions } from "@/lib/mentions-server";
import { removeStoredFiles } from "@/lib/uploads";
import { timeoutRefusal, writeAudit } from "@/lib/moderation-db";
import { frozenRefusal } from "@/lib/legacy-cutover";
import { editMessageSchema } from "@/lib/validations/message";
import { removeMessageSchema } from "@/lib/validations/moderation";
import { guardMutation } from "@/lib/same-origin";

/**
 * PATCH /api/servers/[id]/channels/[channelId]/messages/[messageId]
 * Edit a message; the message gets its editedAt time.
 * Authorization: Only message author can edit. An edit puts new text in front of the server, which is posting, so it asks what
 * sending asks: a member who may no longer post (a guest in a server that is read only for guests) gets 403, and one who is
 * timed out gets 403 `timed_out`, with when it ends and why. Someone who may not read the channel (a
 * private one they are not on, which includes an author who has been taken off it) gets 404, as for a missing channel.
 */
export const PATCH = guardMutation(withStorableParams(async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string; channelId: string; messageId: string }> }
) {
  try {
    const { id: serverId, channelId, messageId } = await context.params;

    // Step 1: Authenticate user
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    // From the cut-over no plaintext is written, edits included
    const frozen = plaintextRefused();
    if (frozen) return frozen;

    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized: No valid session" },
        { status: 401 }
      );
    }

    // Step 1b: A private channel is a missing one to whoever may not read it
    if (!(await findReadableChannel(user.id, serverId, channelId))) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    // Step 1c: A member who may not post may not edit either: the same rule as sending
    if (!(await canPost(user.id, serverId))) {
      return NextResponse.json({ error: "You do not have permission to post in this server" }, { status: 403 });
    }

    // Step 2: A timed-out member reads and does not write
    const timedOut = await timeoutRefusal(user.id, serverId);
    if (timedOut) return timedOut;

    // A server that is switched to end-to-end encryption keeps its plaintext history read-only
    const legacy = await frozenRefusal(serverId);
    if (legacy) return legacy;

    // Step 2b: Parse and validate body
    const read = await readJson(request);
    if (!read.ok) return read.response;
    const validation = editMessageSchema.safeParse(read.data);

    if (!validation.success) {
      return NextResponse.json(
        { error: "Invalid input", details: validation.error.issues },
        { status: 400 }
      );
    }

    // A mention token stays only for a member of this server; any other stays plain text
    const { content, mentioned } = await keepMemberMentions(validation.data.content, serverId, user.id, channelId);

    // Step 3: Check if user can edit this message
    const canEdit = await canEditMessage(user.id, messageId, serverId, channelId);

    if (!canEdit) {
      return NextResponse.json(
        { error: "Forbidden: You can only edit your own messages" },
        { status: 403 }
      );
    }

    // Step 4: Update message. While a report of it is open the old text goes into the edit trail, in the same transaction.
    const update = (db: Pick<typeof prisma, "message">) =>
      db.message.update({
        where: { id: messageId },
        data: {
          content,
          // Saving an edit marks the message, whatever the new text is
          editedAt: new Date(),
          // The mentions follow the new text: the rows of the old text go, the rows of the new one come
          mentions: { deleteMany: {}, create: mentioned.map((userId) => ({ userId })) },
        },
        include: messageWithAuthor,
      });
    const reported = (await prisma.report.count({ where: { targetMessageId: messageId, handledAt: null } })) > 0;
    const updatedMessage = reported
      ? await prisma.$transaction(async (tx) => {
          const before = await tx.message.findUnique({ where: { id: messageId }, select: { content: true } });
          if (before) await tx.messageEdit.create({ data: { messageId, previousContent: before.content } });
          return update(tx);
        })
      : await update(prisma);

    // Step 5: Tell every open client of this server, then return the updated message (the same shape the event carries)
    const message = toRealtimeMessage(updatedMessage);
    publish(serverId, { type: "message.updated", message, audience: await channelAudience(channelId) });

    return NextResponse.json({ message });
  } catch (error) {
    console.error("PATCH /api/servers/[id]/channels/[channelId]/messages/[messageId] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}));

/**
 * DELETE /api/servers/[id]/channels/[channelId]/messages/[messageId]
 * Delete a message, with its files.
 * Authorization: RBAC matrix, the ladder of canKickMember
 * - Anyone can delete their own messages
 * - Owner can delete the messages of moderators and guests
 * - Moderator can delete the messages of guests
 * - Nobody removes the message of an equal or a higher role
 * - Owner and Moderator can delete a message whose author has left (kicked, banned or an account deleted)
 * - Nobody who may not read the channel (a private one they are not on) deletes anything in it: 404, as for a missing channel
 * Removing someone else's message is a moderation action: the body has to carry `{ reason }` (400 without it), and
 * the delete and its audit entry are written in one transaction. Deleting your own message needs no reason and
 * leaves no entry.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string; channelId: string; messageId: string }> }
) {
  try {
    const { id: serverId, channelId, messageId } = await context.params;

    // Step 1: Authenticate user
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized: No valid session" },
        { status: 401 }
      );
    }

    // Step 1b: A private channel is a missing one to whoever may not read it
    if (!(await findReadableChannel(user.id, serverId, channelId))) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    // Step 2: Check if user can delete this message (RBAC)
    const removal = await getMessageRemoval(user.id, messageId, serverId, channelId);

    if (!removal) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to delete this message" },
        { status: 403 }
      );
    }

    // Step 2b: Someone else's message goes with a reason, which the audit entry keeps
    let reason: string | null = null;
    if (!removal.own) {
      // No body, or one that is not JSON, is a missing reason: answered below
      const read = await readJson(request);
      if (!read.ok && read.kind === "unstorable") return read.response;
      const reasonCheck = removeMessageSchema.safeParse(read.ok ? read.data : {});
      if (!reasonCheck.success) {
        return NextResponse.json({ error: reasonCheck.error.issues[0].message }, { status: 400 });
      }
      reason = reasonCheck.data.reason;
    }

    // Step 3: Delete message (the deleted row comes back, for the event). The replies to it are marked first, in the
    // same transaction: the database sets their replyToId to null, and the mark is what keeps "Original message deleted".
    const [, deletedMessage] = await prisma.$transaction([
      prisma.message.updateMany({ where: { replyToId: messageId }, data: { replyToDeleted: true } }),
      prisma.message.delete({ where: { id: messageId }, include: messageWithAuthor }),
      // A moderator's removal is one audit entry, in the same transaction as the delete; the text is not kept in it
      ...(removal.own
        ? []
        : [writeAudit(prisma, { serverId, action: "MESSAGE_DELETE", actorId: user.id, targetId: removal.authorUserId, reason })]),
    ]);

    // Step 4: The rows of its files went with it; the files themselves go now that the delete has committed
    await removeStoredFiles((deletedMessage.attachments ?? []).map((file) => file.id));

    // Step 5: Tell every open client of this server
    publish(serverId, { type: "message.deleted", message: toRealtimeMessage(deletedMessage), audience: await channelAudience(channelId) });

    // Step 6: Return success
    return NextResponse.json({
      success: true,
      message: "Message deleted successfully",
    });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/channels/[channelId]/messages/[messageId] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}));
