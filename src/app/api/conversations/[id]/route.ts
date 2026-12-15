import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findConversationFor, mayMessage, otherParticipantId } from "@/lib/direct";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/conversations/[id]
 * One conversation: its id, the other person in the public shape (null when their account is gone) and whether the
 * caller may send now (the two still share a server and neither has blocked the other: one answer, whoever blocked). Only the two participants may read it; anyone
 * else gets 404, the same answer as for an id that does not exist.
 */
export const GET = withStorableParams(async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await context.params;
    const conversation = await findConversationFor(user.id, id);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const otherId = otherParticipantId(conversation, user.id);
    const [other, canSend] = otherId
      ? await Promise.all([prisma.user.findUnique({ where: { id: otherId }, select: PUBLIC_USER_SELECT }), mayMessage(user.id, otherId)])
      : [null, false];

    return NextResponse.json({ conversation: { id: conversation.id, other: other ? toPublicUser(other) : null, canSend } });
  } catch (error) {
    console.error("GET /api/conversations/[id] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
