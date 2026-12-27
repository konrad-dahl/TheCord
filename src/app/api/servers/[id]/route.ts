import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser, isServerMember } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { canEditServer, canDeleteServer, canGenerateInvite } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { updateServerSchema } from "@/lib/validations/server";
import { inviteSummary, liveInvitesInclude } from "@/lib/invites";
import { endStreams } from "@/lib/realtime/stream-guard";
import { publish } from "@/lib/realtime/bus";
import { ZodError } from "zod";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { attachmentIdsWhere } from "@/lib/attachments-db";
import { removeStoredFiles } from "@/lib/uploads";
import { guardMutation } from "@/lib/same-origin";
import { closeRooms, voiceChannelIdsOf } from "@/lib/voice-db";
import { sealedOnWire, shownName } from "@/lib/sealed-names";

/**
 * GET /api/servers/[id]
 * Returns server data if user is authenticated and a member
 */
export const GET = withStorableParams(async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id: serverId } = await context.params;
  const { user, refusal } = await getAcceptedUser(request.headers);
  if (refusal) return refusal;

  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized: No valid session" },
      { status: 401 },
    );
  }

  const isMember = await isServerMember(user.id, serverId);

  if (!isMember) {
    return NextResponse.json(
      { error: "Forbidden: You are not a member of this server" },
      { status: 403 },
    );
  }

  const server = await prisma.server.findUnique({
    where: { id: serverId },
    include: {
      members: {
        include: { user: { select: PUBLIC_USER_SELECT } },
      },
      owner: { select: PUBLIC_USER_SELECT },
      invites: liveInvitesInclude(),
    },
  });

  if (!server) {
    return NextResponse.json({ error: "Server not found" }, { status: 404 });
  }

  // The invite code goes to owners and moderators; for a guest the key is left out.
  const showInvite = await canGenerateInvite(user.id, serverId);

  return NextResponse.json({
    id: server.id,
    name: shownName(server),
    ...(server.nameSealed && { nameSealed: sealedOnWire(server.nameSealed) }),
    ...(showInvite && inviteSummary(server.invites)),
    ...(showInvite && { requireApproval: server.requireApproval }),
    isRestricted: server.isRestricted,
    description: server.description,
    iconId: server.iconId,
    owner: toPublicUser(server.owner),
    members: server.members.map((m) => ({
      id: m.id,
      userId: m.user.id,
      name: toPublicUser(m.user).name,
      avatarId: m.user.avatarId,
      role: m.role,
      createdAt: m.createdAt,
    })),
    createdAt: server.createdAt,
  });
});

/**
 * PATCH /api/servers/[id]
 * Updates server settings (name, isRestricted, description: plain text of up to 240 characters, "" clears it).
 * Authorization: Owner only
 */
export const PATCH = guardMutation(withStorableParams(async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id: serverId } = await context.params;

  // Step 1: Authenticate user
  const { user, refusal } = await getAcceptedUser(request.headers);
  if (refusal) return refusal;

  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized: No valid session" },
      { status: 401 },
    );
  }

  // Step 2: Check ownership (RBAC)
  const canEdit = await canEditServer(user.id, serverId);

  if (!canEdit) {
    return NextResponse.json(
      { error: "Forbidden: Only the server owner can edit settings" },
      { status: 403 },
    );
  }

  // Step 3: Parse and validate request body with Zod
  let validatedData;
  try {
    const read = await readJson(request);
    if (!read.ok) return read.response;
    validatedData = updateServerSchema.parse(read.data);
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

  // A server on end-to-end encryption keeps no name a person typed: the name is sealed on the owner's device, and `name` holds the id
  const current = await prisma.server.findUnique({ where: { id: serverId }, select: { e2eeEnabledAt: true } });
  const switched = !!current?.e2eeEnabledAt;
  if (switched && validatedData.name !== undefined) {
    return NextResponse.json({ error: "sealed_name_required" }, { status: 400 });
  }
  if (!switched && validatedData.sealedName !== undefined) {
    return NextResponse.json({ error: "not_switched" }, { status: 400 });
  }
  const { sealedName, ...plain } = validatedData;

  // Step 4: Update server
  const server = await prisma.server.update({
    where: { id: serverId },
    data: { ...plain, ...(sealedName !== undefined && { nameSealed: sealedName }) },
    include: {
      owner: { select: PUBLIC_USER_SELECT },
      invites: liveInvitesInclude(),
    },
  });

  // The write has committed: a new name reaches every open client of the server
  if (validatedData.name !== undefined || sealedName !== undefined) publish(serverId, { type: "server.updated", name: shownName(server) });

  // Step 5: Return updated server, with the invite code for whoever may share it
  const showInvite = await canGenerateInvite(user.id, serverId);
  return NextResponse.json({
    id: server.id,
    name: shownName(server),
    ...(server.nameSealed && { nameSealed: sealedOnWire(server.nameSealed) }),
    ...(showInvite && inviteSummary(server.invites)),
    ...(showInvite && { requireApproval: server.requireApproval }),
    isRestricted: server.isRestricted,
    description: server.description,
    iconId: server.iconId,
    owner: toPublicUser(server.owner),
    createdAt: server.createdAt,
  });
}));

/**
 * DELETE /api/servers/[id]
 * Deletes a server and all associated data (members, messages, files, its icon, etc.).
 * Authorization: Owner only
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id: serverId } = await context.params;

  // Step 1: Authenticate user
  const { user, refusal } = await getAcceptedUser(request.headers);
  if (refusal) return refusal;

  if (!user) {
    return NextResponse.json(
      { error: "Unauthorized: No valid session" },
      { status: 401 },
    );
  }

  // Destructive: a proof of the second factor younger than ten minutes, and never an impersonated session
  const stale = await requireFreshProof(user, request.headers);
  if (stale) return stale;

  // Step 2: Check ownership (RBAC)
  const canDelete = await canDeleteServer(user.id, serverId);

  if (!canDelete) {
    return NextResponse.json(
      { error: "Forbidden: Only the server owner can delete the server" },
      { status: 403 },
    );
  }

  // Step 3: Delete server (Prisma cascade deletes members/messages). The members are read first: each one's
  // open stream has to end, and the cascade takes their rows away. So are the ids of the files of its channels: the
  // rows of the files go with the channels, and the files themselves are removed once the delete has committed.
  const members = await prisma.member.findMany({
    where: { serverId },
    select: { id: true, userId: true },
  });
  const fileIds = await attachmentIdsWhere({ channel: { serverId } });
  const icon = await prisma.server.findUnique({ where: { id: serverId }, select: { iconId: true } });
  // The rooms of its voice channels are closed once the rows are gone, which disconnects whoever is in them
  const voiceChannelIds = await voiceChannelIdsOf(serverId);
  await prisma.server.delete({
    where: { id: serverId },
  });
  await removeStoredFiles(icon?.iconId ? [...fileIds, icon.iconId] : fileIds);
  await closeRooms(voiceChannelIds);
  for (const member of members) {
    publish(serverId, { type: "member.removed", userId: member.userId, memberId: member.id });
    endStreams(member.userId, { serverId });
  }

  // Step 4: Return success
  return NextResponse.json(
    { message: "Server deleted successfully" },
    { status: 200 },
  );
}));
