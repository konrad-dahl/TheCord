import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { loadReportsPage } from "@/lib/chat-page-data/reports";
import type { Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import ReportsView, { ReportsNoAccess } from "@/site/pages/ReportsView";

interface ReportsPageProps {
  lang: Lang;
  /** A server's queue has the server's id; the site's own queue (reports outside servers) has none. */
  params?: Promise<{ id: string }>;
  /** `show=handled` lists the handled reports; anything else lists the open ones. */
  searchParams: Promise<{ show?: string }>;
}

/**
 * A queue of reports: a server's (its owner and moderators read it) or the site's own, for the reports of direct messages and
 * of people met outside a server (only the site's owner reads it). Each report shows what was reported, why, who reported it
 * and when, with a button that marks it handled. A report about the reader is never listed. A person who may not read the
 * queue gets the same "no access" page whether or not it holds anything, and no report is read for them. The data is
 * loadReportsPage's, which the chat client reads from /api/chat/servers/[id]/reports; the body is ReportsView.
 */
export default async function ReportsPage({ lang, params, searchParams }: ReportsPageProps) {
  const serverId = params ? (await params).id : null;
  const show = (await searchParams).show;
  const here = serverId ? pathTo(lang, "serverReports", { id: serverId }) : pathTo(lang, "siteReports");
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(here);
    return null;
  }
  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  const data = await loadReportsPage(user, { serverId, show });
  // This page has always shown a person who is out, banned or not, the same "no access" page
  if (data.kind !== "ok") return <ReportsNoAccess lang={lang} site={!serverId} />;
  return <ReportsView lang={lang} data={data} />;
}
