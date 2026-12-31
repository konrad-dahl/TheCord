import type { User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { findConversationFor, listConversations, mayMessage, otherParticipantId } from "@/lib/direct";
import { blockedIdsOf } from "@/lib/blocks";
import { waitingCounts } from "@/lib/join-waiting";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { toRailEntry } from "./out";
import type { MessagesPage, MessagesPageOk, RailEntry } from "./types";

/**
 * The person's direct messages: the list of conversations, and the conversation `conversationId` names (none on the list's
 * own address). A conversation id that is not the person's own answers `notFound`, the same as an id that does not exist, so
 * an address reveals nothing about other people's conversations. For a person who is signed in, has shown the second factor
 * and has accepted the terms.
 */
export async function loadMessagesPage(user: User, conversationId?: string | null): Promise<MessagesPage> {
  let active: MessagesPageOk["active"] = null;
  if (conversationId) {
    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) return { kind: "notFound", what: "conversation" };

    const otherId = otherParticipantId(conversation, user.id);
    const [other, canSend] = otherId
      ? await Promise.all([prisma.user.findUnique({ where: { id: otherId }, select: PUBLIC_USER_SELECT }), mayMessage(user.id, otherId)])
      : [null, false];
    active = { id: conversation.id, other: other ? toPublicUser(other) : null, canSend };
  }

  const [conversations, blockedIds, waitingToJoin] = await Promise.all([listConversations(user.id), blockedIdsOf(user.id), prisma.joinRequest.count({ where: { userId: user.id } })]);

  // The person's servers for the phone's rail. The messages do not depend on it.
  const rail: RailEntry[] = await prisma.member
    .findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" }, // the order the person joined in, as on a server's page
      select: { serverId: true, role: true, server: { select: { name: true, nameSealed: true, iconId: true } } },
    })
    .then(async (memberships) => {
      const waiting = await waitingCounts(memberships);
      return memberships.map((m) => toRailEntry(m, waiting));
    })
    .catch((error) => {
      console.error("The servers of the rail:", error);
      return [];
    });

  return { kind: "ok", encrypted: e2eeEnabled(), viewer: toPublicUser(user), conversations, waitingToJoin, active, blockedIds, rail, now: new Date().toISOString() };
}
