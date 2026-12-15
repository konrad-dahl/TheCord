import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { Prisma, type Channel } from "@prisma/client";
import { ZodError } from "zod";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canRenameChannel, canReorderChannels, canDeleteChannel, isServerOwner } from "@/lib/rbac";
import { updateChannelSchema } from "@/lib/validations/channel";
import { publish } from "@/lib/realtime/bus";
import { channelOrder, moveChannel, toRealtimeChannel } from "@/lib/realtime/channel";
import { removeStoredFiles } from "@/lib/uploads";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/**
 * PATCH /api/servers/[id]/channels/[channelId]
 * Rename a channel (name), set or clear its topic (plain text of up to 120 characters, "" clears it) and move it in the
 * list (position, counted from 0). The channels around it are renumbered, and every channel that changed gets its own
 * channel.updated event.
 * Authorization: Owner only
 */
export const PATCH = withStorableParams(async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const { id: serverId, channelId } = await context.params;

    // Step 1: Authenticate user
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized: No valid session" },
        { status: 401 }
      );
    }

    // Step 2: Parse and validate request body with Zod
    let validatedData;
    try {
      const read = await readJson(request);
      if (!read.ok) return read.response;
      validatedData = updateChannelSchema.parse(read.data);
    } catch (error) {
      if (error instanceof ZodError) {
        return NextResponse.json({ error: error.issues[0].message }, { status: 400 });
      }
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    // Step 3: Check ownership (RBAC), for each thing the request changes
    if (validatedData.name !== undefined && !(await canRenameChannel(user.id, serverId))) {
      return NextResponse.json(
        { error: "Forbidden: Only the server owner can rename channels" },
        { status: 403 }
      );
    }
    if (validatedData.topic !== undefined && !(await canRenameChannel(user.id, serverId))) {
      return NextResponse.json(
        { error: "Forbidden: Only the server owner can set a channel topic" },
        { status: 403 }
      );
    }
    if (validatedData.position !== undefined && !(await canReorderChannels(user.id, serverId))) {
      return NextResponse.json(
        { error: "Forbidden: Only the server owner can reorder channels" },
        { status: 403 }
      );
    }

    // Step 4: Find the channel among its server's channels
    const channels = await prisma.channel.findMany({
      where: { serverId },
      orderBy: channelOrder,
    });
    const channel = channels.find((c) => c.id === channelId);
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    // Step 5: Work out what changes. A move puts the channel at its place and numbers the list 0, 1, 2, ... again;
    // a channel that is only renamed keeps its stored position.
    const wire = channels.map(toRealtimeChannel);
    const target = wire.find((c) => c.id === channelId)!;
    const after =
      validatedData.position === undefined ? wire : moveChannel(wire, channelId, validatedData.position);

    const changes = after
      .map((c) => ({
        id: c.id,
        data: {
          ...(c.id === channelId && validatedData.name !== undefined && validatedData.name !== c.name
            ? { name: validatedData.name }
            : {}),
          ...(c.id === channelId && validatedData.topic !== undefined && validatedData.topic !== c.topic
            ? { topic: validatedData.topic }
            : {}),
          ...(c.position !== wire.find((w) => w.id === c.id)!.position ? { position: c.position } : {}),
        },
      }))
      .filter((change) => Object.keys(change.data).length > 0);

    if (changes.length === 0) {
      return NextResponse.json({ channel: target });
    }

    // Step 6: Update, all or none
    let updated: Channel[];
    try {
      // (serverId, position) is unique and checked on every row, so a swap would meet itself half way: the channels that
      // move first step to a negative position (free, since positions count from 0), then take their own.
      const moved = changes.filter((change) => change.data.position !== undefined);
      // The server's row is locked first, so reorders and creates of one server go one after the other: left to run
      // together, their row and index waits form a cycle and Postgres ends one of them with a deadlock (a 500).
      const written = await prisma.$transaction([
        prisma.$queryRaw`SELECT "id" FROM "Server" WHERE "id" = ${serverId} FOR UPDATE`,
        ...moved.map((change) =>
          prisma.channel.update({ where: { id: change.id }, data: { position: -1 - change.data.position! } })
        ),
        ...changes.map((change) => prisma.channel.update({ where: { id: change.id }, data: change.data })),
      ]);
      updated = written.slice(1 + moved.length) as Channel[];
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        // Another reorder or create took a position in between; nothing was written
        const taken = await prisma.channel.findFirst({
          where: { serverId, name: validatedData.name ?? undefined, id: { not: channelId } },
          select: { id: true },
        });
        if (validatedData.name !== undefined && taken) {
          return NextResponse.json(
            { error: "A channel with that name already exists" },
            { status: 409 }
          );
        }
        return NextResponse.json(
          { error: "The channels were changed at the same time, try again" },
          { status: 409 }
        );
      }
      throw error;
    }

    // Step 7: The writes have committed: tell every open client of this server, then return the channel
    const changed = updated.map(toRealtimeChannel);
    for (const channelNow of changed) publish(serverId, { type: "channel.updated", channel: channelNow });

    return NextResponse.json({ channel: changed.find((c) => c.id === channelId) ?? target });
  } catch (error) {
    console.error("PATCH /api/servers/[id]/channels/[channelId] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
});

/**
 * DELETE /api/servers/[id]/channels/[channelId]
 * Delete a channel, its messages and their files. A server always keeps at least one channel, so the last one is refused.
 * Authorization: Owner only
 */
export const DELETE = withStorableParams(async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const { id: serverId, channelId } = await context.params;

    // Step 1: Authenticate user
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized: No valid session" },
        { status: 401 }
      );
    }

    // Step 2: Check if user can delete this channel (RBAC)
    const canDelete = await canDeleteChannel(user.id, channelId, serverId);

    if (!canDelete) {
      // Say which rule said no: the person is not the owner, the channel is not here, or it is the last one.
      if (!(await isServerOwner(user.id, serverId))) {
        return NextResponse.json(
          { error: "Forbidden: Only the server owner can delete channels" },
          { status: 403 }
        );
      }
      const channel = await prisma.channel.findFirst({
        where: { id: channelId, serverId },
        select: { id: true },
      });
      if (!channel) {
        return NextResponse.json({ error: "Channel not found" }, { status: 404 });
      }
      return NextResponse.json(
        { error: "A server must keep at least one channel" },
        { status: 409 }
      );
    }

    // Step 3: Delete the channel (the database removes its messages and the rows of their files; the deleted row comes
    // back, for the event, with the ids of the files, read before the delete). The server's row is locked while the
    // channels are counted, so two deletes at once cannot both leave the server with none: the second one waits, counts
    // again and is refused.
    let deleted;
    try {
      deleted = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Server" WHERE "id" = ${serverId} FOR UPDATE`;
        const remaining = await tx.channel.count({ where: { serverId } });
        if (remaining <= 1) return null;
        const files = await tx.attachment.findMany({ where: { channelId }, select: { id: true } });
        const channel = await tx.channel.delete({ where: { id: channelId } });
        return { channel, fileIds: files.map((file) => file.id) };
      });
    } catch (error) {
      // The same channel was deleted by another request a moment ago
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        return NextResponse.json({ error: "Channel not found" }, { status: 404 });
      }
      throw error;
    }
    if (!deleted) {
      return NextResponse.json(
        { error: "A server must keep at least one channel" },
        { status: 409 }
      );
    }

    // Step 4: The delete has committed: the files of the channel go now
    await removeStoredFiles(deleted.fileIds);

    // Step 5: Tell every open client of this server
    publish(serverId, { type: "channel.deleted", channel: toRealtimeChannel(deleted.channel) });

    // Step 6: Return success
    return NextResponse.json({
      success: true,
      message: "Channel deleted successfully",
    });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/channels/[channelId] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
});
