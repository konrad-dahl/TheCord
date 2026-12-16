import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import DirectWorkspace, { type ActiveConversation } from "@/components/direct/DirectWorkspace";
import EncryptedDirectWorkspace from "@/components/direct/EncryptedDirectWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import ServerRail from "@/components/chat/ServerRail";
import { PanelTrack } from "@/components/chat/Panels";
import { channelsForUnread, membershipForUnread, serverUnread, unreadByChannel } from "@/lib/unread";
import { findConversationFor, listConversations, mayMessage, otherParticipantId } from "@/lib/direct";
import { blockedIdsOf } from "@/lib/blocks";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import type { Lang } from "@/i18n/dictionary";

/**
 * The person's direct messages: the list of conversations, and beside it the conversation named by the address (none
 * on the list's own address). On a phone the list is the drawer and the conversation the chat, as on a server's page,
 * and the list's own address opens on the drawer. A conversation id that is not the person's own answers 404, the same page as an id that
 * does not exist, so an address reveals nothing about other people's conversations.
 */
export default async function MessagesPage({ lang, params }: { lang: Lang; params?: Promise<{ id: string }> }) {
  const conversationId = params ? (await params).id : null;
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(conversationId ? pathTo(lang, "conversation", { id: conversationId }) : pathTo(lang, "messages"));
    return null;
  }
  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  let active: ActiveConversation | null = null;
  if (conversationId) {
    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) notFound();

    const otherId = otherParticipantId(conversation, user.id);
    const [other, canSend] = otherId
      ? await Promise.all([prisma.user.findUnique({ where: { id: otherId }, select: PUBLIC_USER_SELECT }), mayMessage(user.id, otherId)])
      : [null, false];
    active = { id: conversation.id, other: other ? toPublicUser(other) : null, canSend };
  }

  const [conversations, blockedIds] = await Promise.all([listConversations(user.id), blockedIdsOf(user.id)]);

  // The person's servers for the phone's rail, each with what is unread in it. The messages do not depend on it.
  const railServers = await prisma.member
    .findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" }, // the order the person joined in, as on a server's page
      select: { ...membershipForUnread(user.id), server: { select: { name: true, iconId: true, channels: channelsForUnread(user.id) } } },
    })
    .then(async (memberships) => {
      const unreadMap = await unreadByChannel(memberships);
      return memberships.map((m) => ({ id: m.serverId, name: m.server.name, iconId: m.server.iconId, ...serverUnread(m.server.channels, unreadMap) }));
    })
    .catch((error) => {
      console.error("The servers of the rail:", error);
      return [];
    });

  const workspaceProps = {
    viewer: toPublicUser(user),
    initialConversations: conversations,
    initialNow: new Date().toISOString(),
    active,
    rail: <ServerRail servers={railServers} activeId={null} messagesActive />,
  };

  // With the encryption switch on, the conversations are made and read on the person's device; with it off the page is what it was
  if (e2eeEnabled()) {
    return (
      <BlocksProvider initial={blockedIds}>
        <E2eeProvider enabled profile={user.id}>
          <PanelTrack className="server-chat-page has-panels direct-page" initial={active ? "chat" : "drawer"}>
            <EncryptedDirectWorkspace {...workspaceProps} />
          </PanelTrack>
        </E2eeProvider>
      </BlocksProvider>
    );
  }

  return (
    <BlocksProvider initial={blockedIds}>
      <PanelTrack className="server-chat-page has-panels direct-page" initial={active ? "chat" : "drawer"}>
        <DirectWorkspace {...workspaceProps} />
      </PanelTrack>
    </BlocksProvider>
  );
}
