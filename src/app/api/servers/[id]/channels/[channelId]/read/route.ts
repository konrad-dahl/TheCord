import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { findReadableChannel } from "@/lib/channel-access";
import { readChannelSchema } from "@/lib/validations/read";
import { publish } from "@/lib/realtime/bus";
import { readBaseline } from "@/lib/unread";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/**
 * POST /api/servers/[id]/channels/[channelId]/read { upTo: messageId }
 * Move the caller's read marker for the channel forward to that message's createdAt (requires membership). The marker
 * never moves backward: reading an older message than the marker leaves it where it is. The new marker is published as
 * channel.read to the caller's own connections only, so their other devices clear too.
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

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const body = read.data;
    const validation = readChannelSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }

    // The channel has to be one of this server's and one this person reads, and the message one of this channel's
    const channel = await findReadableChannel(user.id, serverId, channelId);
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }
    const message = await prisma.message.findFirst({
      where: { id: validation.data.upTo, channelId },
      select: { createdAt: true },
    });
    if (!message) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    // Forward only, and safe against two reads at once: the row is made if it is missing, then moved only when the
    // stored time is earlier than the new one. The insert is one ON CONFLICT DO NOTHING statement: an upsert with an
    // empty update looks first and inserts after, and the second of two reads then fails on the unique index.
    const to = readBaseline(member.createdAt, message.createdAt);
    const where = { memberId_channelId: { memberId: member.id, channelId } };
    await prisma.channelRead.createMany({
      data: [{ memberId: member.id, channelId, lastReadAt: to }],
      skipDuplicates: true,
    });
    await prisma.channelRead.updateMany({
      where: { memberId: member.id, channelId, lastReadAt: { lt: to } },
      data: { lastReadAt: to },
    });
    const stored = await prisma.channelRead.findUnique({ where, select: { lastReadAt: true } });
    const lastReadAt = (stored?.lastReadAt ?? to).toISOString();

    publish(serverId, { type: "channel.read", userId: user.id, channelId, lastReadAt });

    return NextResponse.json({ channelId, lastReadAt });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels/[channelId]/read error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
