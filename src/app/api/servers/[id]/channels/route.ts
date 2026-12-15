import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/read-body";
import { headers } from "next/headers";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember, canCreateChannel } from "@/lib/rbac";
import { createChannelSchema } from "@/lib/validations/channel";
import { publish } from "@/lib/realtime/bus";
import { channelOrder, toRealtimeChannel } from "@/lib/realtime/channel";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/servers/[id]/channels
 * List the channels of a server in the order they are shown (requires membership)
 */
export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId } = await context.params;

    // Check membership
    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json(
        { error: "You are not a member of this server" },
        { status: 403 }
      );
    }

    const channels = await prisma.channel.findMany({
      where: { serverId },
      orderBy: channelOrder,
    });

    return NextResponse.json({ channels: channels.map(toRealtimeChannel) });
  } catch (error) {
    console.error("GET /api/servers/[id]/channels error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/servers/[id]/channels
 * Create a channel at the end of the list
 * Authorization: Owner only
 */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId } = await context.params;

    // Check ownership (RBAC)
    const canCreate = await canCreateChannel(user.id, serverId);
    if (!canCreate) {
      return NextResponse.json(
        { error: "Forbidden: Only the server owner can create channels" },
        { status: 403 }
      );
    }

    // Validate input
    let validatedData;
    try {
      const read = await readJson(req);
      if (!read.ok) return read.response;
      validatedData = createChannelSchema.parse(read.data);
    } catch (error) {
      if (error instanceof ZodError) {
        return NextResponse.json({ error: error.issues[0].message }, { status: 400 });
      }
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    // The new channel goes last
    const last = await prisma.channel.aggregate({
      where: { serverId },
      _max: { position: true },
    });

    let channel;
    try {
      channel = await prisma.channel.create({
        data: {
          serverId,
          name: validatedData.name,
          position: (last._max.position ?? -1) + 1,
        },
      });
    } catch (error) {
      // The name is unique inside a server
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return NextResponse.json(
          { error: "A channel with that name already exists" },
          { status: 409 }
        );
      }
      throw error;
    }

    // The write has committed: tell every open client of this server.
    const wire = toRealtimeChannel(channel);
    publish(serverId, { type: "channel.created", channel: wire });

    return NextResponse.json({ channel: wire }, { status: 201 });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
