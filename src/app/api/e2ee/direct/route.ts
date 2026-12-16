import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { num, serverError, unauthorized } from "@/lib/e2ee-server/access";

/**
 * GET /api/e2ee/direct
 * The caller's encrypted direct conversations, metadata only: `{ conversations: [{ conversationId, groupId, otherUserId,
 * lastSeq }], selfGroupId }`. `lastSeq` is the number of the newest message stored in the group, so a client that knows how
 * far it has read (the marker it keeps in its own group) can say how many messages wait without opening one. The server
 * holds no text, no sender and no kind of message, so that is all it can say. A conversation whose other account is gone is
 * listed with `otherUserId: null`. `selfGroupId` is the group of the person's own devices, or null before it is made.
 */
export async function GET() {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const conversations = await prisma.conversation.findMany({
      where: { OR: [{ userOneId: user.id }, { userTwoId: user.id }] },
      select: { id: true, userOneId: true, userTwoId: true },
    });
    const bound = conversations.length === 0 ? [] : await prisma.e2eeDirect.findMany({ where: { conversationId: { in: conversations.map((c) => c.id) } } });
    const groups = bound.length === 0 ? [] : await prisma.e2eeGroup.findMany({ where: { id: { in: bound.map((b) => b.groupId) } } });
    const self = await prisma.e2eeSelfGroup.findUnique({ where: { userId: user.id } });

    return NextResponse.json({
      conversations: bound.map((b) => {
        const conversation = conversations.find((c) => c.id === b.conversationId)!;
        const other = conversation.userOneId === user.id ? conversation.userTwoId : conversation.userOneId;
        return {
          conversationId: b.conversationId,
          groupId: b.groupId,
          otherUserId: other,
          lastSeq: num(groups.find((g) => g.id === b.groupId)?.nextSeq ?? 0),
        };
      }),
      selfGroupId: self?.groupId ?? null,
    });
  } catch (error) {
    return serverError("GET /api/e2ee/direct", error);
  }
}
