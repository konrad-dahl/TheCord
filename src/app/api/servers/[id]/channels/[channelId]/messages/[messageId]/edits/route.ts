import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { findReadableChannel } from "@/lib/channel-access";
import { mayReadReport } from "@/lib/moderation";

/**
 * GET /api/servers/[id]/channels/[channelId]/messages/[messageId]/edits
 * The edit trail of a message: the texts it had before the author changed it, oldest first, as
 * `{ edits: [{ id, content, replacedAt }] }`. The trail holds only the edits made while a report of the message was open,
 * so it is empty for a message nobody reported. It is read by the owner and the moderators of the server and by nobody
 * else, and not by the author of the message: whoever is reported never reads a report about them (src/lib/moderation.ts
 * mayReadReport), and a trail that exists says there is one. Everyone else, and a message that is not in this channel,
 * gets 404.
 */
export const GET = withStorableParams(async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string; channelId: string; messageId: string }> },
) {
  try {
    const { id: serverId, channelId, messageId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });

    const [member, channel, message] = await Promise.all([
      getServerMember(user.id, serverId),
      findReadableChannel(user.id, serverId, channelId),
      prisma.message.findFirst({ where: { id: messageId, serverId, channelId }, select: { authorUserId: true } }),
    ]);
    if (!member || !channel || !message || !mayReadReport({ serverId, targetUserId: message.authorUserId }, { userId: user.id, role: member.role, isSiteOwner: false })) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const edits = await prisma.messageEdit.findMany({
      where: { messageId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, previousContent: true, createdAt: true },
    });
    return NextResponse.json({
      edits: edits.map((edit) => ({ id: edit.id, content: edit.previousContent, replacedAt: edit.createdAt })),
    });
  } catch (error) {
    console.error("GET /api/servers/[id]/channels/[channelId]/messages/[messageId]/edits error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
