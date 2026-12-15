import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { findReadableChannel } from "@/lib/channel-access";
import { messageWithAuthor, toRealtimeMessage } from "@/lib/realtime/message";
import { PIN_LIMIT } from "@/lib/pins";

/**
 * GET /api/servers/[id]/channels/[channelId]/pins
 * The messages pinned to a channel, the most recently pinned first, as `{ pins, limit }` (at most PIN_LIMIT, so no paging).
 * Authorization: any member who reads the channel; a private channel the person is not on answers 404, as for a channel
 * that does not exist.
 */
export const GET = withStorableParams(async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string; channelId: string }> },
) {
  try {
    const { id: serverId, channelId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });

    if (!(await getServerMember(user.id, serverId))) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }
    if (!(await findReadableChannel(user.id, serverId, channelId))) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    const rows = await prisma.message.findMany({
      where: { channelId, pinnedAt: { not: null } },
      include: messageWithAuthor,
      orderBy: [{ pinnedAt: "desc" }, { id: "desc" }],
      take: PIN_LIMIT,
    });
    return NextResponse.json({ pins: rows.map(toRealtimeMessage), limit: PIN_LIMIT });
  } catch (error) {
    console.error("GET /api/servers/[id]/channels/[channelId]/pins error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
