import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { z } from "zod";
import { getAcceptedUser } from "@/lib/auth";
import { plaintextRefused } from "@/lib/e2ee-server/flag";
import { prisma } from "@/lib/prisma";
import { canPost, getServerMember } from "@/lib/rbac";
import { channelAudience, findReadableChannel } from "@/lib/channel-access";
import { timeoutRefusal } from "@/lib/moderation-db";
import { frozenRefusal } from "@/lib/legacy-cutover";
import { MAX_REACTIONS_PER_MESSAGE, normalizeEmoji } from "@/lib/emoji";
import { toPublicUser } from "@/lib/public-user";
import { publish } from "@/lib/realtime/bus";
import { REACTION_RATE, rateRefusal } from "@/lib/limits";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string; channelId: string; messageId: string }>;
}

const addReactionSchema = z.object({
  emoji: z.string().max(64, "A reaction is a single emoji"),
});

/**
 * POST /api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions
 * React to a message with one emoji: { emoji }. Reacting is posting, so the rule for posting applies: a guest in a
 * server that is read only for guests is refused with 403. The emoji is checked on the server (one Unicode emoji,
 * ZWJ sequences and skin tones allowed) and a message holds at most 20 different ones. A person reacts with a given
 * emoji once: the same request again answers 200 and changes nothing. A new reaction answers 201 and reaches every open
 * client of the server as reaction.added. With `E2EE_ENABLED=true` it answers 409 `end_to_end_required` before it stores anything.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(req.headers);
    if (refusal) return refusal;
    // From the cut-over a reaction is an encrypted message of the server's group: this route stores none (taking one back still works)
    const frozen = plaintextRefused();
    if (frozen) return frozen;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Reacting is quick, so the limit is wide; more than REACTION_RATE answers 429 with Retry-After
    const tooFast = rateRefusal("reaction", user.id, REACTION_RATE);
    if (tooFast) return tooFast;

    const { id: serverId, channelId, messageId } = await context.params;

    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    if (!(await canPost(user.id, serverId))) {
      return NextResponse.json({ error: "You do not have permission to post in this server" }, { status: 403 });
    }

    // A member who is timed out reads and does not write: the answer says when it ends and why
    const timedOut = await timeoutRefusal(user.id, serverId);
    if (timedOut) return timedOut;

    // A server that is switched to end-to-end encryption keeps its plaintext history read-only
    const legacy = await frozenRefusal(serverId);
    if (legacy) return legacy;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const body = addReactionSchema.safeParse(read.data);
    const emoji = body.success ? normalizeEmoji(body.data.emoji) : null;
    if (!emoji) {
      return NextResponse.json({ error: "A reaction must be a single emoji" }, { status: 400 });
    }

    // The channel has to be one this person reads, and the message in it
    if (!(await findReadableChannel(user.id, serverId, channelId))) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }
    const message = await prisma.message.findFirst({
      where: { id: messageId, channelId, serverId },
      select: { id: true },
    });
    if (!message) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    // The count of different emoji is read under a lock on the message, so two reactions at once cannot pass the limit
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Message" WHERE "id" = ${messageId} FOR UPDATE`;

      const existing = await tx.reaction.findUnique({
        where: { messageId_userId_emoji: { messageId, userId: user.id, emoji } },
        select: { id: true },
      });
      if (existing) return "exists" as const;

      const used = await tx.reaction.groupBy({ by: ["emoji"], where: { messageId } });
      if (used.length >= MAX_REACTIONS_PER_MESSAGE && !used.some((u) => u.emoji === emoji)) return "full" as const;

      await tx.reaction.create({ data: { messageId, userId: user.id, emoji } });
      return "created" as const;
    });

    if (result === "full") {
      return NextResponse.json(
        { error: `A message holds at most ${MAX_REACTIONS_PER_MESSAGE} different reactions` },
        { status: 400 }
      );
    }
    if (result === "exists") {
      return NextResponse.json({ messageId, emoji, added: false });
    }

    publish(serverId, {
      type: "reaction.added",
      messageId,
      channelId,
      emoji,
      user: toPublicUser(user),
      audience: await channelAudience(channelId),
    });

    return NextResponse.json({ messageId, emoji, added: true }, { status: 201 });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
