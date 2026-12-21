import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { loadServersPage } from "@/lib/chat-page-data/servers";
import ServersList from "@/components/ServersList";
import { type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";

/**
 * The app's home: the servers the person belongs to, the one with the newest message first. A person with none gets
 * the first-run screen (create a server, or join one with an invite).
 */
export default async function ServersPage({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "servers"));
    return null;
  }

  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  const data = await loadServersPage(user, lang);

  return (
    <div className="page">
      <ServersList initialServers={data.servers} firstName={data.firstName} />
    </div>
  );
}
