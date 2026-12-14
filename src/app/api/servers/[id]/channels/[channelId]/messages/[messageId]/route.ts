import { NextRequest, NextResponse } from "next/server";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canDeleteMessage } from "@/lib/rbac";
import { canEditMessage } from "@/lib/rbac-message-edit";
import { z } from "zod";
import { publish } from "@/lib/realtime/bus";
import { messageWithAuthor, toRealtimeMessage } from "@/lib/realtime/message";
import { keepMemberMentions } from "@/lib/mentions-server";
import { removeStoredFiles } from "@/lib/uploads";

const editMessageSchema = z.object({
  content: z.string().min(1).max(2000),
});

/**
 * PATCH /api/servers/[id]/channels/[channelId]/messages/[messageId]
 * Edit a message; the message gets its editedAt time
 * Authorization: Only message author can edit
 */
export async function PATCH(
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

    // Step 2: Parse and validate body
    const body = await request.json();
    const validation = editMessageSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        { error: "Invalid input", details: validation.error.issues },
        { status: 400 }
      );
    }

    // A mention token stays only for a member of this server; any other stays plain text
    const { content, mentioned } = await keepMemberMentions(validation.data.content, serverId, user.id);

    // Step 3: Check if user can edit this message
    const canEdit = await canEditMessage(user.id, messageId, serverId, channelId);

    if (!canEdit) {
      return NextResponse.json(
        { error: "Forbidden: You can only edit your own messages" },
        { status: 403 }
      );
    }

    // Step 4: Update message
    const updatedMessage = await prisma.message.update({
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

    // Step 5: Tell every open client of this server, then return the updated message (the same shape the event carries)
    const message = toRealtimeMessage(updatedMessage);
    publish(serverId, { type: "message.updated", message });

    return NextResponse.json({ message });
  } catch (error) {
    console.error("PATCH /api/servers/[id]/channels/[channelId]/messages/[messageId] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/servers/[id]/channels/[channelId]/messages/[messageId]
 * Delete a message, with its files
 * Authorization: RBAC matrix
 * - Anyone can delete their own messages
 * - Owner/Mod can delete guest messages
 * - Owner/Mod can delete moderator messages
 * - Only Owner can delete owner messages
 */
export async function DELETE(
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

    // Step 2: Check if user can delete this message (RBAC)
    const canDelete = await canDeleteMessage(user.id, messageId, serverId, channelId);

    if (!canDelete) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to delete this message" },
        { status: 403 }
      );
    }

    // Step 3: Delete message (the deleted row comes back, for the event). The replies to it are marked first, in the
    // same transaction: the database sets their replyToId to null, and the mark is what keeps "Original message deleted".
    const [, deletedMessage] = await prisma.$transaction([
      prisma.message.updateMany({ where: { replyToId: messageId }, data: { replyToDeleted: true } }),
      prisma.message.delete({ where: { id: messageId }, include: messageWithAuthor }),
    ]);

    // Step 4: The rows of its files went with it; the files themselves go now that the delete has committed
    await removeStoredFiles((deletedMessage.attachments ?? []).map((file) => file.id));

    // Step 5: Tell every open client of this server
    publish(serverId, { type: "message.deleted", message: toRealtimeMessage(deletedMessage) });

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
}
