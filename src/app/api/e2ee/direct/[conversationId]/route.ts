import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { findConversationFor, mayMessage, otherParticipantId } from "@/lib/direct";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { uuidSchema } from "@/lib/e2ee-server/schemas";
import { WRITE_RATE } from "@/lib/e2ee-server/limits";
import { invalid, isUniqueViolation, limited, liveDevice, notFound, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ conversationId: string }>;
}

const bindSchema = z.strictObject({ groupId: uuidSchema, deviceId: uuidSchema });

/**
 * PUT /api/e2ee/direct/[conversationId] { groupId, deviceId }
 * Binds a group the caller's device made to the conversation, once: from then on the conversation is encrypted and the
 * plaintext routes refuse to send in it. The two people must be allowed to message each other (they share a server and neither
 * blocked the other), the group must belong to no server and hold the caller's device, and no group may be bound already. When
 * the other person bound theirs first the answer is 409 `{ groupId }` with the one that stands, and the caller joins that one.
 * Answers 201 `{ conversationId, groupId }`; the same binding again answers 200.
 */
export const PUT = guardMutation(withStorableParams(async function PUT(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("direct-bind", user.id, WRITE_RATE);
    if (slow) return slow;

    const { conversationId } = await context.params;
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = bindSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    const { groupId, deviceId } = parsed.data;

    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) return notFound("Conversation not found");
    const otherId = otherParticipantId(conversation, user.id);
    if (!otherId || !(await mayMessage(user.id, otherId))) return refuse("You cannot message this person", 403);

    const standing = await prisma.e2eeDirect.findUnique({ where: { conversationId } });
    if (standing) {
      if (standing.groupId === groupId) return NextResponse.json({ conversationId, groupId });
      return NextResponse.json({ error: "This conversation is already encrypted", groupId: standing.groupId }, { status: 409 });
    }

    const group = await prisma.e2eeGroup.findUnique({ where: { id: groupId } });
    if (!group || group.serverId) return notFound("Group not found");
    if (!(await liveDevice(user.id, deviceId)) || !(await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId } }))) {
      return refuse("That device is not in the group", 403);
    }

    try {
      await prisma.e2eeDirect.create({ data: { conversationId, groupId } });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await prisma.e2eeDirect.findUnique({ where: { conversationId } });
      if (raced?.groupId === groupId) return NextResponse.json({ conversationId, groupId });
      return NextResponse.json({ error: "This conversation is already encrypted", groupId: raced?.groupId ?? null }, { status: 409 });
    }
    return NextResponse.json({ conversationId, groupId }, { status: 201 });
  } catch (error) {
    return serverError("PUT /api/e2ee/direct/[conversationId]", error);
  }
}));
