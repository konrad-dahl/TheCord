import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/read-body";
import { headers } from "next/headers";
import { Prisma } from "@prisma/client";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { listConversations, mayMessage, orderPair } from "@/lib/direct";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { openConversationSchema } from "@/lib/validations/direct";
import { guardMutation } from "@/lib/same-origin";
import { CONVERSATION_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";

/**
 * GET /api/conversations
 * The caller's conversations that hold a message, the one with the newest message first, and the total of unread
 * messages. Each row has the other person in the public shape (an id and a name), the start of the last message and the
 * caller's unread count.
 */
export async function GET() {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const conversations = await listConversations(user.id);
    return NextResponse.json({
      conversations,
      unreadTotal: conversations.reduce((sum, conversation) => sum + conversation.unread, 0),
    });
  } catch (error) {
    console.error("GET /api/conversations error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/conversations { userId }
 * Open the conversation with another person: 201 with the new conversation, 200 with the one the two already have.
 * Two people have one conversation whoever opens it. It needs a server the two share and no block between them, in either
 * direction (403 otherwise, with one answer for every reason and whether or not the other person exists), and never
 * with oneself (400). A person may open CONVERSATION_RATE new conversations in a window (lib/limits.ts, counted in the
 * database); the next answers 429 with `Retry-After`.
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const body = read.data;
    const validation = openConversationSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }
    const otherId = validation.data.userId;

    if (otherId === user.id) {
      return NextResponse.json({ error: "You cannot start a conversation with yourself" }, { status: 400 });
    }

    if (!(await mayMessage(user.id, otherId))) {
      return NextResponse.json({ error: "You cannot message this person" }, { status: 403 });
    }

    const other = await prisma.user.findUnique({ where: { id: otherId }, select: PUBLIC_USER_SELECT });
    if (!other) {
      return NextResponse.json({ error: "You cannot message this person" }, { status: 403 });
    }

    const [userOneId, userTwoId] = orderPair(user.id, otherId);
    const pair = { userOneId_userTwoId: { userOneId, userTwoId } };
    let conversation = await prisma.conversation.findUnique({ where: pair, select: { id: true } });
    let created = false;
    if (!conversation) {
      // Only a new conversation counts: opening the one the two already have costs nothing
      const tooMany = await storedRateRefusal("conversation", user.id, CONVERSATION_RATE);
      if (tooMany) return tooMany;
      try {
        conversation = await prisma.conversation.create({ data: { userOneId, userTwoId }, select: { id: true } });
        created = true;
      } catch (error) {
        // Both people opened it at the same moment: the unique pair let one through, and this one reads that row.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
        conversation = await prisma.conversation.findUnique({ where: pair, select: { id: true } });
        if (!conversation) throw error;
      }
    }

    return NextResponse.json({ conversation: { id: conversation.id, other: toPublicUser(other) } }, { status: created ? 201 : 200 });
  } catch (error) {
    console.error("POST /api/conversations error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});

