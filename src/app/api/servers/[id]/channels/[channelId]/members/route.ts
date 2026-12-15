import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canManageChannelAccess } from "@/lib/rbac";
import { listedUserIds } from "@/lib/channel-access";
import { withStorableParams } from "@/lib/path-params";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/**
 * GET /api/servers/[id]/channels/[channelId]/members
 * Who is listed on the channel: `{ isPrivate, userIds }`, the members of the server who read it besides the owner and
 * the moderators (who read every channel and are never listed). The list is what the owner and the moderators edit with
 * PATCH on the channel; a public channel keeps the list it had, which does nothing until the channel is private again.
 * Authorization: Owner and Moderator. Everyone else gets 403 whatever the channel is, so the answer says nothing of a
 * private channel they cannot see.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId, channelId } = await context.params;

    if (!(await canManageChannelAccess(user.id, serverId))) {
      return NextResponse.json(
        { error: "Forbidden: Only the server owner and the moderators can see who reads a channel" },
        { status: 403 }
      );
    }

    const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { isPrivate: true } });
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    return NextResponse.json({ isPrivate: channel.isPrivate, userIds: await listedUserIds(channelId) });
  } catch (error) {
    console.error("GET /api/servers/[id]/channels/[channelId]/members error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
