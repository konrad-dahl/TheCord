import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { getServerMember, canPost } from "@/lib/rbac";
import { channelAudience, findReadableChannel } from "@/lib/channel-access";
import { timeoutRefusal } from "@/lib/moderation-db";
import { publish } from "@/lib/realtime/bus";
import { takeTypingSlot } from "@/lib/realtime/typing-limit";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/**
 * POST /api/servers/[id]/channels/[channelId]/typing
 * Tell the server's members that the caller is typing in this channel (requires the permission to post there). A
 * member may send one signal every three seconds; a faster one answers 429 with Retry-After. The signal is published
 * as typing { channelId, userId } and not stored.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId, channelId } = await context.params;

    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    // Someone who may not write here has nothing to announce (a guest in a read-only server)
    if (!(await canPost(user.id, serverId))) {
      return NextResponse.json({ error: "You do not have permission to post in this server" }, { status: 403 });
    }

    // A member who is timed out reads and does not write: the answer says when it ends and why
    const timedOut = await timeoutRefusal(user.id, serverId);
    if (timedOut) return timedOut;

    // The channel has to be one of this server's, and one this person reads
    const channel = await findReadableChannel(user.id, serverId, channelId);
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    const slot = takeTypingSlot(member.id);
    if (!slot.ok) {
      return NextResponse.json(
        { error: "Too many typing signals" },
        { status: 429, headers: { "Retry-After": String(Math.ceil(slot.retryAfterMs / 1000)) } },
      );
    }

    publish(serverId, { type: "typing", channelId, userId: user.id, audience: await channelAudience(channelId) });

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels/[channelId]/typing error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
