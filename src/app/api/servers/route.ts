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
import { MAX_OWNED_SERVERS, TOO_MANY_SERVERS } from "@/lib/limits";
import { guardMutation } from "@/lib/same-origin";
import { DEFAULT_INVITE_EXPIRY, INVITE_EXPIRIES, newInviteToken, toInviteView } from "@/lib/invites";

/**
 * POST /api/servers
 * Creates a new server with the authenticated user as owner, and its first channel, general. A person owns at most
 * MAX_OWNED_SERVERS (lib/limits.ts); one more answers 409 `{ error }`.
 */
export const POST = guardMutation(async function POST(request: NextRequest) {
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

  // The count of the person's servers is read under a lock on their row, so two creates at once cannot both pass the
  // limit. One nested write is one transaction: the server, its owner's membership and its general channel are created
  // together or not at all, so a server never exists without a channel.
  const created = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
    if ((await tx.server.count({ where: { ownerId: user.id } })) >= MAX_OWNED_SERVERS) return null;
    return tx.server.create({
      data: {
        name: validatedData.name,
        // The column of the first kind of invite is kept for one release and nothing reads it (see Server.inviteCode)
        inviteCode: nanoid(10),
        // The link the owner shares at once: good for a week, with no limit. A new one with other terms replaces it.
        invites: { create: { token: newInviteToken(), createdById: user.id, expiresAt: new Date(Date.now() + INVITE_EXPIRIES[DEFAULT_INVITE_EXPIRY] * 1000) } },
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
        invites: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
  });
  if (!created) {
    return NextResponse.json({ error: TOO_MANY_SERVERS }, { status: 409 });
  }
  const server = created;

  // Step 5: Return created server, with the invite code for whoever may share it (its creator, the owner)
  const showInvite = await canGenerateInvite(user.id, server.id);
  return NextResponse.json(
    {
      id: server.id,
      name: server.name,
      ...(showInvite && server.invites[0] && toInviteView(server.invites[0])),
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
});
