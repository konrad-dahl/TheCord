import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember, canPost } from "@/lib/rbac";
import { createMessageSchema } from "@/lib/validations/message";
import { Prisma } from "@prisma/client";
import { toPublicMessage } from "@/lib/public-user";
import { publish } from "@/lib/realtime/bus";
import { messageWithAuthor, toRealtimeMessage } from "@/lib/realtime/message";
import { keepMemberMentions } from "@/lib/mentions-server";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/**
 * GET /api/servers/[id]/channels/[channelId]/messages
 * List the messages of one channel (requires membership). The cursor and the page size work inside the channel.
 */
export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId, channelId } = await context.params;

    // Check membership
    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json(
        { error: "You are not a member of this server" },
        { status: 403 }
      );
    }

    // The channel has to be one of this server's
    const channel = await prisma.channel.findFirst({
      where: { id: channelId, serverId },
      select: { id: true },
    });
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    // Cursor pagination: Get 'before' and 'limit' from query params
    const { searchParams } = new URL(req.url);
    const before = searchParams.get("before");
    const limit = Math.min(parseInt(searchParams.get("limit") || "100"), 100);

    // Build where clause for cursor
    const where: Prisma.MessageWhereInput = { channelId };

    if (before) {
      // Get the cursor message to compare against; a message of another channel is no cursor here
      const cursorMessage = await prisma.message.findFirst({
        where: { id: before, channelId },
        select: { sentAt: true, sequence: true, id: true },
      });

      if (cursorMessage) {
        // Fetch messages before this cursor (older messages)
        where.OR = [
          { sentAt: { lt: cursorMessage.sentAt } },
          {
            sentAt: cursorMessage.sentAt,
            sequence: { lt: cursorMessage.sequence },
          },
          {
            sentAt: cursorMessage.sentAt,
            sequence: cursorMessage.sequence,
            id: { lt: cursorMessage.id },
          },
        ];
      }
    }

    // Fetch messages with proper ordering
    const messages = await prisma.message.findMany({
      where,
      include: messageWithAuthor,
      orderBy: [
        { sentAt: "desc" },
        { sequence: "desc" },
        { id: "desc" },
      ],
      take: limit,
    });

    // Reverse to get chronological order (oldest to newest)
    const orderedMessages = messages.reverse();

    return NextResponse.json({ messages: orderedMessages.map(toPublicMessage) });
  } catch (error) {
    console.error("GET /api/servers/[id]/channels/[channelId]/messages error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/servers/[id]/channels/[channelId]/messages
 * Create a new message in a channel (requires post permission). `replyToId` makes it a reply to a message of the same channel.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId, channelId } = await context.params;

    // Check membership and get member record
    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json(
        { error: "You are not a member of this server" },
        { status: 403 }
      );
    }

    // Check post permission (respects isRestricted)
    const hasPostPermission = await canPost(user.id, serverId);
    if (!hasPostPermission) {
      return NextResponse.json(
        { error: "You do not have permission to post in this server" },
        { status: 403 }
      );
    }

    // The channel has to be one of this server's
    const channel = await prisma.channel.findFirst({
      where: { id: channelId, serverId },
      select: { id: true },
    });
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    // Validate input
    const body = await req.json();
    const validation = createMessageSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.issues[0].message },
        { status: 400 }
      );
    }

    // A mention token stays only for a member of this server; any other stays plain text
    const { content, mentioned } = await keepMemberMentions(validation.data.content, serverId, user.id);

    const replyToId = validation.data.replyToId ?? null;

    // Clock skew validation (±5 minutes)
    const serverTime = new Date();
    const clientTime = new Date(validation.data.sentAt);
    const skewMs = Math.abs(serverTime.getTime() - clientTime.getTime());

    if (skewMs > 5 * 60 * 1000) {
      return NextResponse.json(
        { error: "Client clock skew too large. Please sync your system clock." },
        { status: 400 }
      );
    }

    // Idempotency check: Check if message with this clientId already exists
    const existing = await prisma.message.findUnique({
      where: { clientId: validation.data.clientId },
      include: messageWithAuthor,
    });

    if (existing) {
      // Idempotent: Verify content, sequence and channel match
      if (
        existing.content !== content ||
        existing.sequence !== validation.data.sequence ||
        existing.channelId !== channelId ||
        // A reply whose original was deleted since has no link left to compare
        ((existing.replyToId ?? null) !== replyToId && !existing.replyToDeleted)
      ) {
        return NextResponse.json(
          { error: "Duplicate clientId with different content/sequence" },
          { status: 409 }
        );
      }
      // Return existing message (idempotent success)
      return NextResponse.json(toPublicMessage(existing), { status: 201 });
    }

    // A reply answers a message of this same channel; a message of another channel (or none at all) is refused
    if (replyToId) {
      const original = await prisma.message.findFirst({
        where: { id: replyToId, channelId },
        select: { id: true },
      });
      if (!original) {
        return NextResponse.json(
          { error: "You can only reply to a message in the same channel" },
          { status: 400 }
        );
      }
    }

    // Create message
    const message = await prisma.message.create({
      data: {
        clientId: validation.data.clientId,
        content,
        sentAt: clientTime,
        sequence: validation.data.sequence,
        memberId: member.id,
        serverId,
        channelId,
        replyToId,
        ...(mentioned.length > 0 && { mentions: { create: mentioned.map((userId) => ({ userId })) } }),
      },
      include: messageWithAuthor,
    });

    // The write has committed: tell every open client of this server (the message carries its channel).
    publish(serverId, { type: "message.created", message: toRealtimeMessage(message) });

    return NextResponse.json(toPublicMessage(message), { status: 201 });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels/[channelId]/messages error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
