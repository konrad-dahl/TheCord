import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import EncryptedDirectWorkspace from "@/components/direct/EncryptedDirectWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import Icon from "@/components/Icon";
import ServerRail from "@/components/chat/ServerRail";
import { PanelTrack } from "@/components/chat/Panels";
import { loadMessagesPage } from "@/lib/chat-page-data/messages";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import { getT, type Lang } from "@/i18n/dictionary";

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

  const data = await loadMessagesPage(user, conversationId);
  if (data.kind !== "ok") notFound();
  const { active } = data;

  // With the encryption switch off there are no messages, and no conversation holds one
  if (!e2eeEnabled()) {
    const { t } = getT(lang);
    return (
      <div className="state-page" data-no-encryption>
        <div className="state-card">
          <span className="state-icon">
            <Icon name="lock" size={24} />
          </span>
          <h1 className="state-title">{t.chat.offTitle}</h1>
          <p className="state-text">{t.chat.offText}</p>
          <Link href={pathTo(lang, "servers")} className="btn">
            {t.common.yourServers}
          </Link>
        </div>
      </div>
    );
  }

  const workspaceProps = {
    viewer: data.viewer,
    initialConversations: data.conversations,
    initialNow: data.now,
    waitingToJoin: data.waitingToJoin,
    memberOf: data.rail.map((server) => server.id),
    active,
    rail: <ServerRail servers={data.rail} activeId={null} messagesActive />,
  };

  return (
    <BlocksProvider initial={data.blockedIds}>
      <E2eeProvider enabled profile={user.id}>
        <PanelTrack className="server-chat-page has-panels direct-page" initial={active ? "chat" : "drawer"}>
          <EncryptedDirectWorkspace {...workspaceProps} />
        </PanelTrack>
      </E2eeProvider>
    </BlocksProvider>
  );
}
