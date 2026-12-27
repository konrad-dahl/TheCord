import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { isStorableText, readJson } from "@/lib/read-body";
import { parseLimit } from "@/lib/validations/page";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { plaintextRefused } from "@/lib/e2ee-server/flag";
import { prisma } from "@/lib/prisma";
import { getServerMember, canPost } from "@/lib/rbac";
import { channelAudience, findReadableChannel } from "@/lib/channel-access";
import { createMessageSchema } from "@/lib/validations/message";
import { Prisma } from "@prisma/client";
import { toPublicMessage } from "@/lib/public-user";
import { publish } from "@/lib/realtime/bus";
import { messageWithAuthor, toRealtimeMessage } from "@/lib/realtime/message";
import { announceMentions, keepMemberMentions } from "@/lib/mentions-server";
import { AttachmentClaimError, claimUploads } from "@/lib/attachments-db";
import { timeoutRefusal } from "@/lib/moderation-db";
import { frozenRefusal } from "@/lib/legacy-cutover";
import { MESSAGE_RATE, rateRefusal } from "@/lib/limits";
import { readBaseline } from "@/lib/unread";
import { markBlockedAuthors } from "@/lib/blocks";
import { guardMutation } from "@/lib/same-origin";
import { privateChannelRefusal, privateChannelsBlocked } from "@/lib/e2ee-server/private-channels";
import { PRIVATE_CHANNEL_CLOSED } from "@/lib/private-channel-block";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/** The messages before and after a message in the channel's order: sent time, then sequence, then id. */
function olderThan(at: { sentAt: Date; sequence: number; id: string }): Prisma.MessageWhereInput {
  return {
    OR: [
      { sentAt: { lt: at.sentAt } },
      { sentAt: at.sentAt, sequence: { lt: at.sequence } },
      { sentAt: at.sentAt, sequence: at.sequence, id: { lt: at.id } },
    ],
  };
}

function newerThan(at: { sentAt: Date; sequence: number; id: string }): Prisma.MessageWhereInput {
  return {
    OR: [
      { sentAt: { gt: at.sentAt } },
      { sentAt: at.sentAt, sequence: { gt: at.sequence } },
      { sentAt: at.sentAt, sequence: at.sequence, id: { gt: at.id } },
    ],
  };
}

/**
 * GET /api/servers/[id]/channels/[channelId]/messages
 * List the messages of one channel (requires membership and, for a private channel, being on its list or an owner or a
 * moderator: anyone else gets 404, as for a channel that does not exist). The cursor and the page size work inside the channel.
 *
 * With `around=<messageId>` the newest page is left out and the answer is the window around that message: up to half of
 * `limit` (default 50) older messages, the message itself and up to half newer ones, oldest first, as
 * `{ messages, hasOlder, hasNewer }`. A message that is not in this channel answers 404. This is how a search hit
 * opens in its place.
 *
 * Every message whose author the caller has blocked carries `authorBlocked: true` (and so does the quote of a reply to
 * one), the text left in place for the page to put behind a notice; no other message has the key.
 *
 * The newest page also carries `readAt`: how far the caller had read the channel when they asked (their read marker, never
 * earlier than their membership), so the list can put its New divider before the first message after it.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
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

    // The channel has to be one of this server's, and one this person reads: a private channel is a missing one to anyone else
    const channel = await findReadableChannel(user.id, serverId, channelId);
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    // Cursor pagination: Get 'before' and 'limit' from query params
    const { searchParams } = new URL(req.url);
    const before = searchParams.get("before");
    const around = searchParams.get("around");

    if ([before, around].some((value) => value !== null && !isStorableText(value))) {
      return NextResponse.json({ error: "The query holds a character that cannot be stored" }, { status: 400 });
    }

    if (around) {
      const page = parseLimit(searchParams.get("limit"), 50, 100);
      if (!page.ok) return NextResponse.json({ error: page.error }, { status: 400 });
      const half = Math.max(1, Math.floor(page.limit / 2));
      const target = await prisma.message.findFirst({
        where: { id: around, channelId },
        include: messageWithAuthor,
      });
      if (!target) {
        return NextResponse.json({ error: "Message not found" }, { status: 404 });
      }

      // One more than half on each side tells whether there is more beyond the window
      const [older, newer] = await Promise.all([
        prisma.message.findMany({
          where: { channelId, ...olderThan(target) },
          include: messageWithAuthor,
          orderBy: [{ sentAt: "desc" }, { sequence: "desc" }, { id: "desc" }],
          take: half + 1,
        }),
        prisma.message.findMany({
          where: { channelId, ...newerThan(target) },
          include: messageWithAuthor,
          orderBy: [{ sentAt: "asc" }, { sequence: "asc" }, { id: "asc" }],
          take: half + 1,
        }),
      ]);

      const window = [...older.slice(0, half).reverse(), target, ...newer.slice(0, half)];
      return NextResponse.json({
        messages: await markBlockedAuthors(user.id, window.map(toPublicMessage)),
        hasOlder: older.length > half,
        hasNewer: newer.length > half,
      });
    }

    const page = parseLimit(searchParams.get("limit"), 100, 100);
    if (!page.ok) return NextResponse.json({ error: page.error }, { status: 400 });
    const limit = page.limit;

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
        Object.assign(where, olderThan(cursorMessage));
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

    // Only the first page of a channel needs the marker; a page of older messages is asked with `before`
    let readAt: string | undefined;
    if (!before) {
      const read = await prisma.channelRead.findUnique({
        where: { memberId_channelId: { memberId: member.id, channelId } },
        select: { lastReadAt: true },
      });
      readAt = readBaseline(member.createdAt, read?.lastReadAt).toISOString();
    }

    return NextResponse.json({ messages: await markBlockedAuthors(user.id, orderedMessages.map(toPublicMessage)), ...(readAt && { readAt }) });
  } catch (error) {
    console.error("GET /api/servers/[id]/channels/[channelId]/messages error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
});

/**
 * POST /api/servers/[id]/channels/[channelId]/messages
 * Create a new message in a channel (requires post permission, and no timeout: 403 `timed_out` with `until` and `reason`; and
 * the right to read the channel, else 404). `replyToId` makes it a reply to a message of the same channel.
 * The stored `sentAt` is the server's time at the write; a `sentAt` in the body is ignored. `attachmentIds` puts files the sender uploaded earlier on it (at most 5; each has to be theirs, from this channel and
 * not yet sent), and the text may then be empty. The files are claimed in the same transaction that creates the message.
 * A person may send MESSAGE_RATE messages (lib/limits.ts) in a window, here and in conversations together; the next answers 429 with `Retry-After`.
 * A repeated `clientId` with the same content answers the stored message, to its author only: the same id from anyone else is a 409.
 * With `E2EE_ENABLED=true` nothing is stored here (409): a reader of a private channel is told that the channel is closed for now.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;
    // A private channel takes nothing for now, as ciphertext either: its readers are told that, and not to send it encrypted
    if (user && privateChannelsBlocked()) {
      const { id, channelId } = await context.params;
      if ((await findReadableChannel(user.id, id, channelId))?.isPrivate) return privateChannelRefusal(PRIVATE_CHANNEL_CLOSED);
    }
    // From the cut-over no plaintext message is stored: the encrypted route takes the message as ciphertext
    const frozen = plaintextRefused();
    if (frozen) return frozen;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // More than MESSAGE_RATE messages in a short while answers 429 with Retry-After
    const tooFast = rateRefusal("message", user.id, MESSAGE_RATE);
    if (tooFast) return tooFast;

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

    // A member who is timed out reads and does not post: the answer says when it ends and why
    const timedOut = await timeoutRefusal(user.id, serverId);
    if (timedOut) return timedOut;

    // A server that is switched to end-to-end encryption keeps its plaintext history read-only
    const legacy = await frozenRefusal(serverId);
    if (legacy) return legacy;

    // The channel has to be one of this server's, and one this person reads: a private channel is a missing one to anyone else
    const channel = await findReadableChannel(user.id, serverId, channelId);
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    // Validate input
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const validation = createMessageSchema.safeParse(read.data);

    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.issues[0].message },
        { status: 400 }
      );
    }

    // A mention token stays only for a member of this server who reads this channel; any other stays plain text
    const { content, mentioned } = await keepMemberMentions(validation.data.content, serverId, user.id, channelId);

    const replyToId = validation.data.replyToId ?? null;
    const attachmentIds = [...new Set(validation.data.attachmentIds ?? [])];

    // Idempotency check: Check if message with this clientId already exists
    const existing = await prisma.message.findUnique({
      where: { clientId: validation.data.clientId },
      include: messageWithAuthor,
    });

    if (existing) {
      // Idempotent: Verify the author, content, sequence and channel match. A clientId another person already used is
      // never answered with their message: it is a 409, as in a conversation.
      if (
        (existing.authorUserId ?? existing.member?.userId ?? null) !== user.id ||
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
    const data = {
      clientId: validation.data.clientId,
      content,
      // The server's clock at the write orders the channel; the client's time is not asked for
      sentAt: new Date(),
      sequence: validation.data.sequence,
      memberId: member.id,
      // The account is kept apart from the membership, so a kick or a ban leaves the author on the message
      authorUserId: user.id,
      serverId,
      channelId,
      replyToId,
      ...(mentioned.length > 0 && { mentions: { create: mentioned.map((userId) => ({ userId })) } }),
    };
    let message;
    try {
      if (attachmentIds.length === 0) {
        message = await prisma.message.create({ data, include: messageWithAuthor });
      } else {
        message = await prisma.$transaction(async (tx) => {
          const created = await tx.message.create({ data, include: messageWithAuthor });
          const attachments = await claimUploads(tx, {
            ids: attachmentIds,
            uploaderId: user.id,
            place: { channelId, messageId: created.id },
          });
          return { ...created, attachments };
        });
      }
    } catch (error) {
      if (error instanceof AttachmentClaimError) {
        return NextResponse.json({ error: "Attachment not found" }, { status: 400 });
      }
      // The membership or the channel went between the check above and the insert (a kick, a deleted channel or
      // server): the foreign key refuses the row, and the answer is the one the person gets when not a member
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
        const field = String(error.meta?.field_name ?? error.meta?.constraint ?? "");
        if (field.includes("channelId")) {
          return NextResponse.json({ error: "Channel not found" }, { status: 404 });
        }
        return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
      }
      throw error;
    }

    // The write has committed: tell every open client of this server that reads the channel (the message carries its channel).
    const realtime = toRealtimeMessage(message);
    publish(serverId, { type: "message.created", message: realtime, audience: await channelAudience(channelId) });

    // Each person the message is worth an alert to (mentioned, answered, or on "all messages") hears of it on their own stream, so a browser notification reaches them on any page
    if (realtime.member) {
      await announceMentions({
        serverId,
        channelId,
        messageId: message.id,
        content: message.content,
        author: realtime.member.user,
        mentioned,
        replyToUserId: message.replyTo?.member?.userId ?? null,
      });
    }

    return NextResponse.json(toPublicMessage(message), { status: 201 });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels/[channelId]/messages error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}));
