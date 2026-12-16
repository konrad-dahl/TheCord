import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { isStorableText, readJson } from "@/lib/read-body";
import { parseLimit } from "@/lib/validations/page";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  directMessageWithAuthor,
  findConversationFor,
  olderThan,
  otherParticipantId,
  mayMessage,
  toDirectMessageWire,
} from "@/lib/direct";
import { publishToUsers } from "@/lib/realtime/direct";
import { createDirectMessageSchema } from "@/lib/validations/direct";
import type { Prisma } from "@prisma/client";
import { AttachmentClaimError, claimUploads } from "@/lib/attachments-db";
import { markBlockedAuthors } from "@/lib/blocks";
import { MESSAGE_RATE, rateRefusal } from "@/lib/limits";
import { guardMutation } from "@/lib/same-origin";
import { boundGroupId } from "@/lib/e2ee-server/direct";
import { plaintextRefused } from "@/lib/e2ee-server/flag";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/conversations/[id]/messages
 * The messages of a conversation, oldest first, with cursor pagination (`before=<messageId>`, `limit` up to 100).
 * Only the two participants may read; anyone else gets 404. Reading stays open after the two stop sharing a server, and
 * after a block, in either direction. A message by a person the caller has blocked carries `authorBlocked: true`, its text
 * left in place; the blocked person's own read has no mark, and nothing in it says they are blocked.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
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
    if (before !== null && !isStorableText(before)) {
      return NextResponse.json({ error: "The query holds a character that cannot be stored" }, { status: 400 });
    }
    const page = parseLimit(searchParams.get("limit"), 100, 100);
    if (!page.ok) return NextResponse.json({ error: page.error }, { status: 400 });
    const limit = page.limit;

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

    return NextResponse.json({ messages: await markBlockedAuthors(user.id, messages.reverse().map(toDirectMessageWire)) });
  } catch (error) {
    console.error("GET /api/conversations/[id]/messages error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});

/**
 * POST /api/conversations/[id]/messages
 * Send a message. It needs at least one server the two people share at this moment and no block between them, in either
 * direction (403 otherwise, with one answer for every reason); a conversation whose other person is gone has none. A repeated clientId with the same content answers the stored message. The
 * stored `sentAt` is the server's time at the write. The message is published to the two participants' user streams once it is saved. `attachmentIds` puts files the sender
 * uploaded earlier on it (at most 5; each has to be theirs, from this conversation and not yet sent), and the text may
 * then be empty.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;
    // From the cut-over no plaintext message is stored: the encrypted route takes the message as ciphertext
    const frozen = plaintextRefused();
    if (frozen) return frozen;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // The same count as the messages of a server: a conversation is no way round the limit
    const tooFast = rateRefusal("message", user.id, MESSAGE_RATE);
    if (tooFast) return tooFast;

    const { id: conversationId } = await context.params;
    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    // An encrypted conversation takes no plaintext: its messages are sent as ciphertext to /api/e2ee/groups/[groupId]/messages
    if (await boundGroupId(conversationId)) {
      return NextResponse.json({ error: "This conversation is end-to-end encrypted", code: "end_to_end_required" }, { status: 409 });
    }

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const body = read.data;
    const validation = createDirectMessageSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }
    const { clientId, content, sequence } = validation.data;
    const attachmentIds = [...new Set(validation.data.attachmentIds ?? [])];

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

    // The two have to share a server now and neither may have blocked the other. Leaving every shared server, or a
    // block, ends new messages; the history stays readable.
    const otherId = otherParticipantId(conversation, user.id);
    if (!otherId || !(await mayMessage(user.id, otherId))) {
      return NextResponse.json({ error: "You cannot message this person" }, { status: 403 });
    }

    // The server's clock at the write orders the conversation; a `sentAt` in the body is ignored
    const data = { clientId, content, sentAt: new Date(), sequence, authorId: user.id, conversationId };
    let message;
    if (attachmentIds.length === 0) {
      message = await prisma.directMessage.create({ data, include: directMessageWithAuthor });
    } else {
      try {
        message = await prisma.$transaction(async (tx) => {
          const created = await tx.directMessage.create({ data, include: directMessageWithAuthor });
          const attachments = await claimUploads(tx, {
            ids: attachmentIds,
            uploaderId: user.id,
            place: { conversationId, directMessageId: created.id },
          });
          return { ...created, attachments };
        });
      } catch (error) {
        if (error instanceof AttachmentClaimError) {
          return NextResponse.json({ error: "Attachment not found" }, { status: 400 });
        }
        throw error;
      }
    }

    // The write has committed: tell the two participants, and nobody else.
    publishToUsers([conversation.userOneId, conversation.userTwoId], { type: "dm.created", message: toDirectMessageWire(message) });

    return NextResponse.json(toDirectMessageWire(message), { status: 201 });
  } catch (error) {
    console.error("POST /api/conversations/[id]/messages error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
