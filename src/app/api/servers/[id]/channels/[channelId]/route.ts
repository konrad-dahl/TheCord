import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canManageChannelAccess, canRenameChannel, canReorderChannels, canDeleteChannel, isServerOwner } from "@/lib/rbac";
import {
  audienceIds,
  channelAudience,
  listedMemberIds,
  serverUserIds,
  setChannelMembers,
  UnknownMemberError,
} from "@/lib/channel-access";
import { writeAudit } from "@/lib/moderation-db";
import { isSwitched } from "@/lib/legacy-cutover";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { announceRemovals, closeChannelGroup } from "@/lib/e2ee-server/removal";
import { updateChannelSchema } from "@/lib/validations/channel";
import { publish } from "@/lib/realtime/bus";
import { channelOrder, moveChannel, toRealtimeChannel } from "@/lib/realtime/channel";
import { removeStoredFiles } from "@/lib/uploads";
import { guardMutation } from "@/lib/same-origin";
import { closeRooms } from "@/lib/voice-db";
import { privateChannelRefusal, privateChannelsBlocked } from "@/lib/e2ee-server/private-channels";
import { PRIVATE_CHANNELS_UNAVAILABLE } from "@/lib/private-channel-block";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/** The last public channel of a server cannot be made private: the guests would be left with nothing to read. */
class LastPublicChannelError extends Error {
  constructor() {
    super("A server must keep at least one public channel");
    this.name = "LastPublicChannelError";
  }
}

/** The channel was deleted between the first look and the locked write. */
class ChannelGoneError extends Error {
  constructor() {
    super("Channel not found");
    this.name = "ChannelGoneError";
  }
}

/**
 * PATCH /api/servers/[id]/channels/[channelId]
 * Rename a channel (name), set or clear its topic (plain text of up to 120 characters, "" clears it) and move it in the
 * list (position, counted from 0). The channels around it are renumbered, and every channel that changed gets its own
 * channel.updated event, sent only to the people who may read that channel.
 * `isPrivate` makes the channel private or public, and `userIds` is the list of the members of the server who read a
 * private channel besides the owner and the moderators (the list replaces the old one; making a channel public keeps
 * it, so making it private again brings the same people back). The flag cannot be set on the last public channel of the
 * server (409). Whoever stops reading the channel is sent channel.deleted on their own stream, so it leaves their list at once; whoever starts gets it as channel.updated.
 * Authorization: name, topic and position are for the Owner only; making a channel private and the list of who reads it
 * are for the Owner and the moderators, and making a private channel public is for the Owner only (audit F-12: a moderator
 * who flipped it would hand its whole history to every member). Every change of who reads a channel writes one audit entry,
 * CHANNEL_ACCESS, in the transaction of the change.
 * With `E2EE_ENABLED=true` a private channel is a group of the devices of the people listed on it, and the owner and the
 * moderators read it only when listed (see channel-access.ts). Making it private lists the person who did it, so the group
 * has someone to make it, and making it public closes the group (a later private channel is a new group), so what the channel
 * said while it was private is never readable by the people it is opened to. The answer then carries `rekey`: "create" or "close".
 * For now a request that would make a public channel private is refused (409) while the encryption is on, with nothing changed
 * (lib/e2ee-server/private-channels.ts); a channel that is private already keeps its list editable and can be made public.
 */
export const PATCH = guardMutation(withStorableParams(async function PATCH(request: NextRequest, context: RouteContext) {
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

    // A server on end-to-end encryption names its channels with a sealed name and keeps no plain one
    const switched = await isSwitched(serverId);
    if (switched && validatedData.name !== undefined) return NextResponse.json({ error: "sealed_name_required" }, { status: 400 });
    if (!switched && validatedData.sealedName !== undefined) return NextResponse.json({ error: "not_switched" }, { status: 400 });

    // Step 3: Check ownership (RBAC), for each thing the request changes
    if ((validatedData.name !== undefined || validatedData.sealedName !== undefined) && !(await canRenameChannel(user.id, serverId))) {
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

    const wantsAccess = validatedData.isPrivate !== undefined || validatedData.userIds !== undefined;
    if (wantsAccess && !(await canManageChannelAccess(user.id, serverId))) {
      return NextResponse.json(
        { error: "Forbidden: Only the server owner and the moderators can change who reads a channel" },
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

    // A private channel is made public by its owner alone, whatever else the request holds
    if (channel.isPrivate && validatedData.isPrivate === false && !(await isServerOwner(user.id, serverId))) {
      return NextResponse.json(
        { error: "Forbidden: Only the server owner can make a private channel public" },
        { status: 403 }
      );
    }

    if (!channel.isPrivate && validatedData.isPrivate === true && privateChannelsBlocked()) {
      return privateChannelRefusal(PRIVATE_CHANNELS_UNAVAILABLE);
    }

    // Step 5: Work out what changes. A move puts the channel at its place and numbers the list 0, 1, 2, ... again;
    // a channel that is only renamed keeps its stored position.
    const wire = channels.map(toRealtimeChannel);
    const target = wire.find((c) => c.id === channelId)!;
    const after =
      validatedData.position === undefined ? wire : moveChannel(wire, channelId, validatedData.position);

    // Who reads it afterwards: private or public, and for a private one the memberships on its list. The list is
    // replaced only when one is sent; making a channel public leaves it as it is (a public channel is read by everyone,
    // so the rows do nothing), and making it private again brings the same people back.
    const nextPrivate = validatedData.isPrivate ?? channel.isPrivate;
    const encrypted = e2eeEnabled();
    const becomesPrivate = nextPrivate && !channel.isPrivate;
    let listed: string[] | null = null;
    if (nextPrivate && validatedData.userIds !== undefined) {
      try {
        listed = await listedMemberIds(serverId, validatedData.userIds);
      } catch (error) {
        if (error instanceof UnknownMemberError) {
          return NextResponse.json({ error: "A person on the list is not a member of this server" }, { status: 400 });
        }
        throw error;
      }
    }
    // A private channel is a group, and a group is made by one of its members: whoever makes the channel private is listed
    // on it (by their own act, in the list of readers anyone can see), whatever list came with the request
    if (encrypted && becomesPrivate) {
      const actor = await prisma.member.findFirst({ where: { userId: user.id, serverId }, select: { id: true } });
      if (actor) {
        const kept = listed ?? (await prisma.channelMember.findMany({ where: { channelId }, select: { memberId: true } })).map((row) => row.memberId);
        listed = [...new Set([...kept, actor.id])];
      }
    }

    const changes = after
      .map((c) => ({
        id: c.id,
        data: {
          ...(c.id === channelId && validatedData.name !== undefined && validatedData.name !== c.name
            ? { name: validatedData.name }
            : {}),
          ...(c.id === channelId && validatedData.sealedName !== undefined ? { nameSealed: validatedData.sealedName } : {}),
          ...(c.id === channelId && validatedData.topic !== undefined && validatedData.topic !== c.topic
            ? { topic: validatedData.topic }
            : {}),
          ...(c.id === channelId && nextPrivate !== channel.isPrivate ? { isPrivate: nextPrivate } : {}),
          ...(c.position !== wire.find((w) => w.id === c.id)!.position ? { position: c.position } : {}),
        },
      }))
      .filter((change) => Object.keys(change.data).length > 0);

    if (changes.length === 0 && !wantsAccess) {
      return NextResponse.json({ channel: target });
    }

    // Step 6: Update, all or none. The server's row is locked first, so reorders, creates and changes of who reads a
    // channel of one server go one after the other: left to run together, their row and index waits form a cycle and
    // Postgres ends one of them with a deadlock (a 500), and two changes of access could both pass the check that a
    // public channel is left.
    let result;
    try {
      // (serverId, position) is unique and checked on every row, so a swap would meet itself half way: the channels that
      // move first step to a negative position (free, since positions count from 0), then take their own.
      const moved = changes.filter((change) => change.data.position !== undefined);
      result = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Server" WHERE "id" = ${serverId} FOR UPDATE`;

        const audienceBefore = wantsAccess ? await channelAudience(channelId, tx) : null;
        const listedBefore = wantsAccess ? (await tx.channelMember.findMany({ where: { channelId }, select: { memberId: true } })).map((row) => row.memberId) : [];
        if (wantsAccess && nextPrivate) {
          // The flag is read again under the lock: another change may have made this channel private since Step 4
          const current = await tx.channel.findFirst({ where: { id: channelId, serverId }, select: { isPrivate: true } });
          if (!current) throw new ChannelGoneError();
          if (!current.isPrivate) {
            const publicLeft = await tx.channel.count({ where: { serverId, isPrivate: false, id: { not: channelId } } });
            if (publicLeft === 0) throw new LastPublicChannelError();
          }
        }

        for (const change of moved) {
          await tx.channel.update({ where: { id: change.id }, data: { position: -1 - change.data.position! } });
        }
        const rows = [];
        for (const change of changes) rows.push(await tx.channel.update({ where: { id: change.id }, data: change.data }));

        if (listed) await setChannelMembers(channelId, listed, tx);
        const audienceAfter = wantsAccess ? await channelAudience(channelId, tx) : null;

        // Who reads the channel changed: one audit entry says so, and a channel that stops being private closes its group
        const listChanged = listed !== null && (listed.length !== listedBefore.length || listed.some((id) => !listedBefore.includes(id)));
        let rekey: "create" | "close" | null = null;
        if (nextPrivate !== channel.isPrivate || listChanged) {
          const what = nextPrivate !== channel.isPrivate ? (nextPrivate ? "made private" : "made public") : "readers changed";
          await writeAudit(tx, { serverId, action: "CHANNEL_ACCESS", actorId: user.id, targetId: null, reason: switched ? what : `#${validatedData.name ?? channel.name}: ${what}` });
        }
        if (nextPrivate !== channel.isPrivate) {
          if (encrypted) {
            if (!nextPrivate) await closeChannelGroup(tx, channelId);
            rekey = nextPrivate ? "create" : "close";
          }
        }
        return { rows, audienceBefore, audienceAfter, rekey };
      });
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
      if (error instanceof LastPublicChannelError) {
        return NextResponse.json({ error: error.message }, { status: 409 });
      }
      if (error instanceof ChannelGoneError) {
        return NextResponse.json({ error: "Channel not found" }, { status: 404 });
      }
      throw error;
    }

    // Step 7: The writes have committed: tell the people who may read each channel that changed, then return the channel
    const changed = result.rows.map(toRealtimeChannel);
    const targetNow = changed.find((c) => c.id === channelId) ?? { ...target, isPrivate: nextPrivate };

    // Whoever read the channel before and does not now loses it from their list at once; whoever reads it now is told
    // of it (a client that already has it takes it as no change)
    let lost: string[] = [];
    let accessChanged = false;
    if (wantsAccess) {
      const everyone =
        result.audienceBefore === null || result.audienceAfter === null ? await serverUserIds(serverId) : [];
      const before = audienceIds(result.audienceBefore, everyone);
      const now = new Set(audienceIds(result.audienceAfter, everyone));
      lost = before.filter((id) => !now.has(id));
      accessChanged = lost.length > 0 || now.size !== before.length || nextPrivate !== channel.isPrivate;
    }

    for (const channelNow of changed) {
      const wireNow = channelNow.id === channelId ? targetNow : channelNow;
      publish(serverId, { type: "channel.updated", channel: wireNow, audience: await channelAudience(channelNow.id) });
    }
    // A change of who reads the channel that touched no column of the row (only its list) is still told to whoever reads it now
    if (accessChanged && !changed.some((c) => c.id === channelId)) {
      publish(serverId, { type: "channel.updated", channel: targetNow, audience: await channelAudience(channelId) });
    }
    if (lost.length > 0) publish(serverId, { type: "channel.deleted", channel: targetNow, audience: lost });

    // Someone who stopped being listed is still in the channel's group until a device takes them out: the server has cut them
    // off already, and the devices that may commit are told that a commit is waiting
    if (encrypted && accessChanged) await announceRemovals({ serverId });

    return NextResponse.json({ channel: targetNow, ...(encrypted && result.rekey ? { rekey: result.rekey } : {}) });
  } catch (error) {
    console.error("PATCH /api/servers/[id]/channels/[channelId] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}));

/**
 * DELETE /api/servers/[id]/channels/[channelId]
 * Delete a channel and its files. A private channel's messages go with its group; a public channel's ciphertext stays in the
 * server's one group until the 30-day rule removes it. A server always keeps at least one channel, and at least one public
 * channel, so the last one of either kind is refused (409).
 * Authorization: Owner only
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(request: NextRequest, context: RouteContext) {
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
    // back, for the event, with the ids of the files, read before the delete, and with the people who read the channel
    // before it went). The server's row is locked while the channels are counted, so two deletes at once cannot both
    // leave the server with none: the second one waits, counts again and is refused. The same goes for the last public
    // channel: a server keeps one, so its guests always have a channel to read.
    let deleted;
    try {
      deleted = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Server" WHERE "id" = ${serverId} FOR UPDATE`;
        const remaining = await tx.channel.count({ where: { serverId } });
        if (remaining <= 1) return "last" as const;
        const target = await tx.channel.findFirst({ where: { id: channelId, serverId }, select: { isPrivate: true } });
        if (!target) throw new ChannelGoneError();
        if (!target.isPrivate) {
          const publicLeft = await tx.channel.count({ where: { serverId, isPrivate: false, id: { not: channelId } } });
          if (publicLeft === 0) return "last-public" as const;
        }
        const audience = await channelAudience(channelId, tx);
        const files = await tx.attachment.findMany({ where: { channelId }, select: { id: true } });
        const channel = await tx.channel.delete({ where: { id: channelId } });
        return { channel, audience, fileIds: files.map((file) => file.id) };
      });
    } catch (error) {
      // The same channel was deleted by another request a moment ago
      if (error instanceof ChannelGoneError) {
        return NextResponse.json({ error: "Channel not found" }, { status: 404 });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        return NextResponse.json({ error: "Channel not found" }, { status: 404 });
      }
      throw error;
    }
    if (deleted === "last") {
      return NextResponse.json(
        { error: "A server must keep at least one channel" },
        { status: 409 }
      );
    }
    if (deleted === "last-public") {
      return NextResponse.json({ error: "A server must keep at least one public channel" }, { status: 409 });
    }

    // Step 4: The delete has committed: the files of the channel go now
    await removeStoredFiles(deleted.fileIds);

    // Step 5: Tell every open client of this server
    publish(serverId, { type: "channel.deleted", channel: toRealtimeChannel(deleted.channel), audience: deleted.audience });

    // A voice channel's room closes, which disconnects whoever is still in it (their rows went with the channel)
    if (deleted.channel.kind === "VOICE") await closeRooms([channelId]);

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
}));
