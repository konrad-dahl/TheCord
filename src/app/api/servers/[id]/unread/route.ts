import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { membershipForUnread, unreadByChannel, type ChannelUnread } from "@/lib/unread";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/servers/[id]/unread
 * What the caller has not read in each channel of the server (requires membership): `channels` maps a channel id to
 * `{ unread, mentions }`, with an entry for every channel the caller may read (a private channel they are not on has none). A message is unread when it is newer than the caller's read
 * marker for the channel and someone else wrote it; `mentions` counts the unread ones that mention the caller.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId } = await context.params;

    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    const membership = await prisma.member.findUnique({
      where: { id: member.id },
      select: membershipForUnread(user.id),
    });
    if (!membership) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    const byChannel = await unreadByChannel([membership]);
    const channels: Record<string, ChannelUnread> = {};
    for (const [channelId, state] of byChannel) channels[channelId] = state;

    return NextResponse.json({ channels });
  } catch (error) {
    console.error("GET /api/servers/[id]/unread error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
