import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import DirectWorkspace, { type ActiveConversation } from "@/components/direct/DirectWorkspace";
import { findConversationFor, listConversations, otherParticipantId, sharesServer } from "@/lib/direct";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import type { Lang } from "@/i18n/dictionary";

/**
 * The person's direct messages: the list of conversations, and beside it the conversation named by the address (none
 * on the list's own address). A conversation id that is not the person's own answers 404, the same page as an id that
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
  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  let active: ActiveConversation | null = null;
  if (conversationId) {
    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) notFound();

    const otherId = otherParticipantId(conversation, user.id);
    const [other, canSend] = otherId
      ? await Promise.all([prisma.user.findUnique({ where: { id: otherId }, select: PUBLIC_USER_SELECT }), sharesServer(user.id, otherId)])
      : [null, false];
    active = { id: conversation.id, other: other ? toPublicUser(other) : null, canSend };
  }

  const conversations = await listConversations(user.id);

  return (
    <DirectWorkspace
      viewer={toPublicUser(user)}
      initialConversations={conversations}
      initialNow={new Date().toISOString()}
      active={active}
    />
  );
}
