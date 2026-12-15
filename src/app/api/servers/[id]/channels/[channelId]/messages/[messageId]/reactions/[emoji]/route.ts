import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { channelAudience, findReadableChannel } from "@/lib/channel-access";
import { normalizeEmoji } from "@/lib/emoji";
import { toPublicUser } from "@/lib/public-user";
import { publish } from "@/lib/realtime/bus";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string; channelId: string; messageId: string; emoji: string }>;
}

/** The emoji of the address: Next hands it over decoded, and a still-encoded one is decoded here. */
function emojiOf(segment: string): string | null {
  const direct = normalizeEmoji(segment);
  if (direct) return direct;
  try {
    return normalizeEmoji(decodeURIComponent(segment));
  } catch {
    return null;
  }
}

/**
 * DELETE /api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/[emoji]
 * Take back one's own reaction. It is always the caller's own: the route removes the row of this person, this message
 * and this emoji and no other, and it asks only for membership (the right to post is not needed), so a guest of a server
 * that became read only can still remove what they put there. Answers 200 `{ removed }`; reaction.removed reaches every open
 * client when a row went.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(req.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId, channelId, messageId, emoji: segment } = await context.params;

    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    const emoji = emojiOf(segment);
    if (!emoji) {
      return NextResponse.json({ error: "A reaction must be a single emoji" }, { status: 400 });
    }

    // The channel has to be one this person reads: someone taken off a private channel can no longer react or take a reaction back
    if (!(await findReadableChannel(user.id, serverId, channelId))) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }
    const message = await prisma.message.findFirst({
      where: { id: messageId, channelId, serverId },
      select: { id: true },
    });
    if (!message) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    const { count } = await prisma.reaction.deleteMany({ where: { messageId, userId: user.id, emoji } });

    if (count > 0) {
      publish(serverId, {
        type: "reaction.removed",
        messageId,
        channelId,
        emoji,
        user: toPublicUser(user),
        audience: await channelAudience(channelId),
      });
    }

    return NextResponse.json({ messageId, emoji, removed: count > 0 });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/[emoji] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
