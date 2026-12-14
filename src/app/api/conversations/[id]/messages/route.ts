import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  directMessageWithAuthor,
  findConversationFor,
  olderThan,
  otherParticipantId,
  sharesServer,
  toDirectMessageWire,
} from "@/lib/direct";
import { publishToUsers } from "@/lib/realtime/direct";
import { createDirectMessageSchema } from "@/lib/validations/direct";
import type { Prisma } from "@prisma/client";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/conversations/[id]/messages
 * The messages of a conversation, oldest first, with cursor pagination (`before=<messageId>`, `limit` up to 100).
 * Only the two participants may read; anyone else gets 404. Reading stays open after the two stop sharing a server.
 */
export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: conversationId } = await context.params;
    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const { searchParams } = new URL(req.url);
    const before = searchParams.get("before");
    const limit = Math.min(parseInt(searchParams.get("limit") || "100") || 100, 100);

    const where: Prisma.DirectMessageWhereInput = { conversationId };
    if (before) {
      const cursor = await prisma.directMessage.findFirst({
        where: { id: before, conversationId },
        select: { sentAt: true, sequence: true, id: true },
      });
      if (cursor) Object.assign(where, olderThan(cursor));
    }

    const messages = await prisma.directMessage.findMany({
      where,
      include: directMessageWithAuthor,
      orderBy: [{ sentAt: "desc" }, { sequence: "desc" }, { id: "desc" }],
      take: limit,
    });

    return NextResponse.json({ messages: messages.reverse().map(toDirectMessageWire) });
  } catch (error) {
    console.error("GET /api/conversations/[id]/messages error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/conversations/[id]/messages
 * Send a message. It needs at least one server the two people share at this moment (403 otherwise); a conversation
 * whose other person is gone has none. A repeated clientId with the same content answers the stored message. The
 * message is published to the two participants' user streams once it is saved.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: conversationId } = await context.params;
    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const body = await req.json().catch(() => null);
    const validation = createDirectMessageSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }
    const { clientId, content, sequence } = validation.data;

    // Clock skew validation (±5 minutes), as for a channel message
    const sentAt = new Date(validation.data.sentAt);
    if (Math.abs(Date.now() - sentAt.getTime()) > 5 * 60 * 1000) {
      return NextResponse.json({ error: "Client clock skew too large. Please sync your system clock." }, { status: 400 });
    }

    // Idempotency: the same send repeated answers the stored message
    const existing = await prisma.directMessage.findUnique({ where: { clientId }, include: directMessageWithAuthor });
    if (existing) {
      if (
        existing.content !== content ||
        existing.sequence !== sequence ||
        existing.conversationId !== conversationId ||
        existing.authorId !== user.id
      ) {
        return NextResponse.json({ error: "Duplicate clientId with different content/sequence" }, { status: 409 });
      }
      return NextResponse.json(toDirectMessageWire(existing), { status: 201 });
    }

    // The two have to share a server now. Leaving every shared server ends new messages; the history stays readable.
    const otherId = otherParticipantId(conversation, user.id);
    if (!otherId || !(await sharesServer(user.id, otherId))) {
      return NextResponse.json({ error: "You share no server with this person" }, { status: 403 });
    }

    const message = await prisma.directMessage.create({
      data: { clientId, content, sentAt, sequence, authorId: user.id, conversationId },
      include: directMessageWithAuthor,
    });

    // The write has committed: tell the two participants, and nobody else.
    publishToUsers([conversation.userOneId, conversation.userTwoId], { type: "dm.created", message: toDirectMessageWire(message) });

    return NextResponse.json(toDirectMessageWire(message), { status: 201 });
  } catch (error) {
    console.error("POST /api/conversations/[id]/messages error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
