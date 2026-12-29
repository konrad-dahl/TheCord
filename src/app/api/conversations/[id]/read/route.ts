import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findConversationFor } from "@/lib/direct";
import { publishToUsers } from "@/lib/realtime/direct";
import { readConversationSchema } from "@/lib/validations/direct";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/conversations/[id]/read { upTo: messageId }
 * Move the caller's read marker for the conversation forward to that message's createdAt. The marker never moves
 * backward. The new marker is published as dm.read to the caller's own connections only, so their other devices clear
 * too and the other person learns nothing. Only a participant may read; anyone else gets 404.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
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

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const body = read.data;
    const validation = readConversationSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }

    const message = await prisma.directMessage.findFirst({
      where: { id: validation.data.upTo, conversationId },
      select: { createdAt: true },
    });
    if (!message) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    // Forward only, and safe against two reads at once: the row is made if it is missing, then moved only when the
    // stored time is earlier than the new one. The insert is one ON CONFLICT DO NOTHING statement: an upsert with an
    // empty update looks first and inserts after, and the second of two reads then fails on the unique index.
    const to = message.createdAt;
    const where = { conversationId_userId: { conversationId, userId: user.id } };
    await prisma.conversationRead.createMany({
      data: [{ conversationId, userId: user.id, lastReadAt: to }],
      skipDuplicates: true,
    });
    await prisma.conversationRead.updateMany({
      where: { conversationId, userId: user.id, lastReadAt: { lt: to } },
      data: { lastReadAt: to },
    });
    const stored = await prisma.conversationRead.findUnique({ where, select: { lastReadAt: true } });
    const lastReadAt = (stored?.lastReadAt ?? to).toISOString();

    publishToUsers([user.id], { type: "dm.read", conversationId, lastReadAt });

    return NextResponse.json({ conversationId, lastReadAt });
  } catch (error) {
    console.error("POST /api/conversations/[id]/read error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
