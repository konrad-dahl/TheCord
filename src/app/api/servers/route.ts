import { NextRequest, NextResponse } from "next/server";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite } from "@/lib/rbac";
import { MemberRole } from "@prisma/client";
import { nanoid } from "nanoid";
import { createServerSchema } from "@/lib/validations/server";
import { DEFAULT_CHANNEL_NAME } from "@/lib/validations/channel";
import { ZodError } from "zod";
import { readJson } from "@/lib/read-body";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { channelOrder, toRealtimeChannel } from "@/lib/realtime/channel";

/**
 * POST /api/servers
 * Creates a new server with the authenticated user as owner, and its first channel, general
 */
export async function POST(request: NextRequest) {
  const { user, refusal } = await getAcceptedUser(request.headers);
  if (refusal) return refusal;

  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized: No valid session" },
      { status: 401 },
    );
  }

  let validatedData;
  try {
    const read = await readJson(request);
    if (!read.ok) return read.response;
    validatedData = createServerSchema.parse(read.data);
  } catch (error) {
    if (error instanceof ZodError) {
      return NextResponse.json(
        { error: error.issues[0].message },
        { status: 400 },
      );
    }
    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400 },
    );
  }

  // One nested write is one transaction: the server, its owner's membership and its general channel are created
  // together or not at all, so a server never exists without a channel.
  const server = await prisma.server.create({
    data: {
      name: validatedData.name,
      inviteCode: nanoid(10),
      isRestricted: validatedData.isRestricted,
      ownerId: user.id,
      members: {
        create: {
          userId: user.id,
          role: MemberRole.OWNER,
        },
      },
      channels: {
        create: {
          name: DEFAULT_CHANNEL_NAME,
          position: 0,
        },
      },
    },
    include: {
      owner: { select: PUBLIC_USER_SELECT },
      members: {
        include: { user: { select: PUBLIC_USER_SELECT } },
      },
      channels: { orderBy: channelOrder },
    },
  });

  // Step 5: Return created server, with the invite code for whoever may share it (its creator, the owner)
  const showInvite = await canGenerateInvite(user.id, server.id);
  return NextResponse.json(
    {
      id: server.id,
      name: server.name,
      ...(showInvite && { inviteCode: server.inviteCode }),
      isRestricted: server.isRestricted,
      owner: toPublicUser(server.owner),
      members: server.members.map((m) => ({
        id: m.id,
        userId: m.user.id,
        name: toPublicUser(m.user).name,
        role: m.role,
        createdAt: m.createdAt,
      })),
      channels: server.channels.map(toRealtimeChannel),
      createdAt: server.createdAt,
    },
    { status: 201 }, // 201 Created
  );
}
