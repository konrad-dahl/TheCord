import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { plaintextRefused } from "@/lib/e2ee-server/flag";
import { prisma } from "@/lib/prisma";
import { directMessageWithAuthor, findConversationFor, toDirectMessageWire } from "@/lib/direct";
import { publishToUsers } from "@/lib/realtime/direct";
import { editDirectMessageSchema } from "@/lib/validations/direct";
import { removeStoredFiles } from "@/lib/uploads";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string; messageId: string }>;
}

/**
 * PATCH /api/conversations/[id]/messages/[messageId]
 * Edit one's own message; it gets its editedAt time. A participant who is not the author gets 403, and a person who is
 * not a participant gets 404. The change is published to the two participants.
 */
export const PATCH = guardMutation(withStorableParams(async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const { id: conversationId, messageId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    // From the cut-over no plaintext is written, edits included
    const frozen = plaintextRefused();
    if (frozen) return frozen;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }

    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const body = read.data;
    const validation = editDirectMessageSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: "Invalid input", details: validation.error.issues }, { status: 400 });
    }

    const target = await prisma.directMessage.findFirst({ where: { id: messageId, conversationId }, select: { id: true, authorId: true } });
    if (!target) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }
    if (target.authorId !== user.id) {
      return NextResponse.json({ error: "Forbidden: You can only edit your own messages" }, { status: 403 });
    }

    const updated = await prisma.directMessage.update({
      where: { id: messageId },
      data: { content: validation.data.content, editedAt: new Date() },
      include: directMessageWithAuthor,
    });

    const message = toDirectMessageWire(updated);
    publishToUsers([conversation.userOneId, conversation.userTwoId], { type: "dm.updated", message });

    return NextResponse.json({ message });
  } catch (error) {
    console.error("PATCH /api/conversations/[id]/messages/[messageId] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));

/**
 * DELETE /api/conversations/[id]/messages/[messageId]
 * Delete one's own message, with its files. A participant who is not the author gets 403, and a person who is not a
 * participant gets 404. The deletion is published to the two participants.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const { id: conversationId, messageId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }

    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const target = await prisma.directMessage.findFirst({ where: { id: messageId, conversationId }, select: { id: true, authorId: true } });
    if (!target) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }
    if (target.authorId !== user.id) {
      return NextResponse.json({ error: "Forbidden: You do not have permission to delete this message" }, { status: 403 });
    }

    const deleted = await prisma.directMessage.delete({ where: { id: messageId }, include: directMessageWithAuthor });
    // The rows of its files went with it; the files themselves go now that the delete has committed
    await removeStoredFiles((deleted.attachments ?? []).map((file) => file.id));
    publishToUsers([conversation.userOneId, conversation.userTwoId], { type: "dm.deleted", message: toDirectMessageWire(deleted) });

    return NextResponse.json({ success: true, message: "Message deleted successfully" });
  } catch (error) {
    console.error("DELETE /api/conversations/[id]/messages/[messageId] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
