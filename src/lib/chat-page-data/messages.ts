import { sealedOnWire, shownName } from "@/lib/sealed-names";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { channelsForUnread, membershipForUnread, serverUnread, unreadByChannel } from "@/lib/unread";
import { findConversationFor, listConversations, mayMessage, otherParticipantId } from "@/lib/direct";
import { blockedIdsOf } from "@/lib/blocks";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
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

  const [conversations, blockedIds] = await Promise.all([listConversations(user.id), blockedIdsOf(user.id)]);

  // The person's servers for the phone's rail, each with what is unread in it. The messages do not depend on it.
  const rail: RailEntry[] = await prisma.member
    .findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" }, // the order the person joined in, as on a server's page
      select: { ...membershipForUnread(user.id), server: { select: { name: true, nameSealed: true, iconId: true, channels: channelsForUnread(user.id) } } },
    })
    .then(async (memberships) => {
      const unreadMap = await unreadByChannel(memberships);
      return memberships.map((m) => ({ id: m.serverId, name: shownName(m.server), ...(m.server.nameSealed && { nameSealed: sealedOnWire(m.server.nameSealed)! }), iconId: m.server.iconId, ...serverUnread(m.server.channels, unreadMap) }));
    })
    .catch((error) => {
      console.error("The servers of the rail:", error);
      return [];
    });

  return { kind: "ok", encrypted: e2eeEnabled(), viewer: toPublicUser(user), conversations, active, blockedIds, rail, now: new Date().toISOString() };
}
