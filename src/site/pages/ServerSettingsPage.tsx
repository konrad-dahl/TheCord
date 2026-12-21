import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { loadServerSettingsPage } from "@/lib/chat-page-data/settings";
import type { Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import ServerSettingsView, { ServerSettingsNoAccess } from "@/site/pages/ServerSettingsView";

interface ServerSettingsPageProps {
  lang: Lang;
  params: Promise<{ id: string }>;
  /** `before` is the id of the last entry of the page before, and asks for the older ones. */
  searchParams: Promise<{ before?: string }>;
}

/**
 * A server's settings: its moderation log (every kick, ban, time-out and removed message, with who did it, to whom, why
 * and when) and the people who are banned, with the way to lift each ban. Only the server's owner and its moderators open
 * it; a guest, and anyone who is not a member, gets the same "no access" page, with no entry read for them. The data is
 * loadServerSettingsPage's, which the chat client reads from /api/chat/servers/[id]/settings; the body is ServerSettingsView.
 */
export default async function ServerSettingsPage({ lang, params, searchParams }: ServerSettingsPageProps) {
  const { id: serverId } = await params;
  const { before } = await searchParams;
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "serverSettings", { id: serverId }));
    return null;
  }
  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  const data = await loadServerSettingsPage(user, { serverId, before });
  // This page has always shown a person who is out, banned or not, the same "no access" page
  if (data.kind !== "ok") return <ServerSettingsNoAccess lang={lang} />;
  return <ServerSettingsView lang={lang} data={data} />;
}
