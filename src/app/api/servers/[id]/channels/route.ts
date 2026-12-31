import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { headers } from "next/headers";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember, canCreateChannel } from "@/lib/rbac";
import { channelAudience, listedMemberIds, listReadableChannels, UnknownMemberError } from "@/lib/channel-access";
import { createChannelSchema, createSealedChannelSchema, type CreateChannelInput } from "@/lib/validations/channel";
import { isSwitched } from "@/lib/legacy-cutover";
import { publish } from "@/lib/realtime/bus";
import { toRealtimeChannel } from "@/lib/realtime/channel";
import { MAX_CHANNELS_PER_SERVER, TOO_MANY_CHANNELS } from "@/lib/limits";
import { guardMutation } from "@/lib/same-origin";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { voiceAvailable } from "@/lib/voice/config";
import { privateChannelRefusal, privateChannelsBlocked } from "@/lib/e2ee-server/private-channels";
import { PRIVATE_CHANNELS_UNAVAILABLE } from "@/lib/private-channel-block";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/servers/[id]/channels
 * List the channels of a server in the order they are shown (requires membership). A private channel is in the list only
 * for the owner, the moderators and the members listed on it; for everyone else it is not there.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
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

    const channels = await listReadableChannels(user.id, serverId);

    return NextResponse.json({ channels: channels.map(toRealtimeChannel) });
  } catch (error) {
    console.error("GET /api/servers/[id]/channels error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
});

const MAX_POSITION_RETRIES = 10;

/**
 * POST /api/servers/[id]/channels
 * Create a channel at the end of the list. Body: `{ name, kind?, isPrivate?, userIds? }`; the kind is TEXT (the default) or
 * VOICE, a room people talk in. A voice channel is refused (503) when voice is not set up on this installation, so nobody
 * makes a room that cannot be joined. On a server on end-to-end encryption the body carries `{ id, sealedName }` in place of
 * `name`: a new UUID and the name sealed for it (409 when the id is taken). `isPrivate` makes it private, and `userIds` lists the members of the server who
 * read it besides the owner and the moderators (who read every channel); both kinds can be private. A server holds at
 * most MAX_CHANNELS_PER_SERVER (lib/limits.ts); one more answers 409 `{ error }`. The count is read under the same lock
 * on the server's row as the position, so creates at once cannot pass it. With `E2EE_ENABLED=true` a private channel is
 * refused (409) for now (lib/e2ee-server/private-channels.ts).
 * Authorization: Owner only
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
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

    // A server on end-to-end encryption names its channels with a sealed name and keeps no plain one
    const switched = await isSwitched(serverId);

    // Validate input
    let validatedData: CreateChannelInput & { id?: string; sealedName?: Buffer };
    try {
      const read = await readJson(req);
      if (!read.ok) return read.response;
      if (switched) {
        if (typeof read.data === "object" && read.data !== null && "name" in read.data) return NextResponse.json({ error: "sealed_name_required" }, { status: 400 });
        const sealed = createSealedChannelSchema.parse(read.data);
        validatedData = { ...sealed, name: "" };
      } else {
        validatedData = createChannelSchema.parse(read.data);
      }
    } catch (error) {
      if (error instanceof ZodError) {
        return NextResponse.json({ error: error.issues[0].message }, { status: 400 });
      }
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    // The new channel goes last. Creates of one server run one after the other under a lock on the server's row; should
    // one still meet a taken position (serverId, position is unique), the insert fails with P2002 and it reads again.
    // The people a private channel lists have to be members of this server (a public channel lists nobody); they are
    // looked up inside the same locked section as the write.
    const isPrivate = validatedData.isPrivate === true;
    if (isPrivate && privateChannelsBlocked()) return privateChannelRefusal(PRIVATE_CHANNELS_UNAVAILABLE);
    if (validatedData.kind === "VOICE" && !voiceAvailable()) {
      return NextResponse.json({ error: "Voice is not available" }, { status: 503 });
    }
    let channel;
    for (let attempt = 0; ; attempt++) {
      try {
        // The server's row is locked first, so the creates and reorders of one server go one after the other and each
        // create reads the position the one before it took; the unique index stays as the backstop
        channel = await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Server" WHERE "id" = ${serverId} FOR UPDATE`;
          let listed = isPrivate ? await listedMemberIds(serverId, validatedData.userIds ?? [], tx) : [];
          // With the encryption on, a private channel is a group made by one of its members: the owner who creates it is listed on it
          if (isPrivate && e2eeEnabled()) {
            const actor = await tx.member.findFirst({ where: { userId: user.id, serverId }, select: { id: true } });
            if (actor) listed = [...new Set([...listed, actor.id])];
          }
          const last = await tx.channel.aggregate({
            where: { serverId },
            _max: { position: true },
          });
          if ((await tx.channel.count({ where: { serverId } })) >= MAX_CHANNELS_PER_SERVER) return null;
          // A sealed name is stored beside the row's id as its plain name, which is unique like any other and tells nothing
          const named = validatedData.sealedName ? { id: validatedData.id, name: validatedData.id!, nameSealed: validatedData.sealedName } : { name: validatedData.name };
          return tx.channel.create({
            data: {
              serverId,
              ...named,
              kind: validatedData.kind,
              position: (last._max.position ?? -1) + 1,
              ...(isPrivate && { isPrivate, members: { create: listed.map((memberId) => ({ memberId })) } }),
            },
          });
        });
        if (!channel) return NextResponse.json({ error: TOO_MANY_CHANNELS }, { status: 409 });
        break;
      } catch (error) {
        if (error instanceof UnknownMemberError) {
          return NextResponse.json({ error: "A person on the list is not a member of this server" }, { status: 400 });
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
          // A person on the list left the server between the check and the write
          return NextResponse.json({ error: "A person on the list is not a member of this server" }, { status: 400 });
        }
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
        if (validatedData.id && (await prisma.channel.findUnique({ where: { id: validatedData.id }, select: { id: true } }))) {
          return NextResponse.json({ error: "A channel with that id already exists" }, { status: 409 });
        }
        // The name is unique inside a server
        const sameName = await prisma.channel.findFirst({
          where: { serverId, name: validatedData.name },
          select: { id: true },
        });
        if (sameName) {
          return NextResponse.json(
            { error: "A channel with that name already exists" },
            { status: 409 }
          );
        }
        // Otherwise another create took the position: try the next free one
        if (attempt >= MAX_POSITION_RETRIES) throw error;
      }
    }

    // The write has committed: tell every open client of this server that may read the channel.
    const wire = toRealtimeChannel(channel);
    publish(serverId, { type: "channel.created", channel: wire, audience: await channelAudience(channel.id) });

    return NextResponse.json({ channel: wire }, { status: 201 });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}));
