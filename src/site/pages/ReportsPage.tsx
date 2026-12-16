import { headers } from "next/headers";
import Link from "next/link";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { loadQueue, type ReportRow } from "@/lib/reports";
import { mayReadReport } from "@/lib/moderation";
import { isSiteOwner } from "@/lib/site-owner";
import Icon from "@/components/Icon";
import LocalTime from "@/components/LocalTime";
import HandleReportButton from "@/components/reports/HandleReportButton";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import { prisma } from "@/lib/prisma";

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
 * queue gets the same "no access" page whether or not it holds anything, and no report is read for them.
 */
export default async function ReportsPage({ lang, params, searchParams }: ReportsPageProps) {
  const serverId = params ? (await params).id : null;
  const showHandled = (await searchParams).show === "handled";
  const { t } = getT(lang);
  const s = t.safety;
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

  const member = serverId ? await getServerMember(user.id, serverId) : null;
  // The same rule the route applies: the reported person never reads a report, and a queue is its readers' alone
  const allowed = mayReadReport(
    { serverId, targetUserId: null },
    { userId: user.id, role: member?.role ?? null, isSiteOwner: isSiteOwner(user) },
  );
  if (!allowed) {
    return (
      <div className="state-page">
        <div className="state-card">
          <span className="state-icon">
            <Icon name="lock" size={24} />
          </span>
          <h1 className="state-title">{s.noAccessTitle}</h1>
          <p className="state-text">{serverId ? s.noAccessText : s.siteNoAccessText}</p>
          <Link href={pathTo(lang, "servers")} className="btn">
            {t.common.yourServers}
          </Link>
        </div>
      </div>
    );
  }

  const serverName = serverId
    ? (await prisma.server.findUnique({ where: { id: serverId }, select: { name: true } }))?.name ?? ""
    : "";
  const reports = await loadQueue({ serverId }, user.id, showHandled);
  const nameOf = (name: string | null) => (name === null ? s.deletedUser : name);

  const renderReport = (report: ReportRow) => (
    <li key={report.id} className="report-item">
      <p className="report-head">
        <span className="report-reason">{s.reasons[report.reason] ?? report.reason}</span>
        <span className="report-kind">{report.kind === "message" ? s.reportedMessage : s.reportedPersonKind}</span>
      </p>
      <dl className="audit-fields">
        <div>
          <dt>{s.reportedPerson}</dt>
          <dd>{nameOf(report.target?.name ?? null)}</dd>
        </div>
        <div>
          <dt>{s.reportedBy}</dt>
          <dd>{nameOf(report.reporter)}</dd>
        </div>
        <div>
          <dt>{s.reportedNote}</dt>
          <dd>{report.note ?? <span className="audit-none">{s.noNote}</span>}</dd>
        </div>
        <div>
          <dt>{s.reportedWhen}</dt>
          <dd>
            <LocalTime iso={report.createdAt} />
          </dd>
        </div>
      </dl>
      {report.kind === "message" && (
        <blockquote className="report-text">
          <span className="report-text-label">{s.reportedText}</span>
          {/* The text is placed as a text node, never as markup */}
          {report.text ? <span className="report-text-body">{report.text}</span> : <span className="audit-none">{report.evidenceExpired ? s.evidenceExpired : s.noText}</span>}
          {report.messageGone && <span className="report-text-note">{s.messageGone}</span>}
        </blockquote>
      )}
      <div className="report-foot">
        {report.handledAt ? (
          <p className="report-handled">
            {s.handledAt} <LocalTime iso={report.handledAt} />
            {report.handledBy !== null && <> · {s.handledBy(report.handledBy)}</>}
          </p>
        ) : (
          <HandleReportButton reportId={report.id} />
        )}
      </div>
    </li>
  );

  return (
    <div className="page server-settings report-queue">
      <header className="page-header">
        <p className="eyebrow">{serverId ? serverName : s.siteReportsLink}</p>
        <h1 className="page-title">{serverId ? s.reportsTitle : s.siteReportsTitle}</h1>
        <Link
          href={serverId ? pathTo(lang, "server", { id: serverId }) : pathTo(lang, "settings")}
          className="btn btn-secondary btn-sm"
        >
          <Icon name="arrow-left" /> {serverId ? t.serverSettings.back : s.back}
        </Link>
      </header>

      <section className="settings-section" aria-labelledby="reports-heading">
        <h2 id="reports-heading" className="settings-heading">
          {showHandled ? s.tabHandled : s.tabOpen}
        </h2>
        <div className="settings-body">
          <p className="settings-lead">{serverId ? s.reportsLead : s.siteReportsLead}</p>
          <nav className="report-tabs" aria-label={s.tabsLabel}>
            <Link href={here} className={`btn btn-sm ${showHandled ? "btn-secondary" : ""}`} aria-current={showHandled ? undefined : "page"}>
              {s.tabOpen}
            </Link>
            <Link
              href={`${here}?show=handled`}
              className={`btn btn-sm ${showHandled ? "" : "btn-secondary"}`}
              aria-current={showHandled ? "page" : undefined}
            >
              {s.tabHandled}
            </Link>
          </nav>
          {reports.length === 0 ? (
            <p className="audit-empty">{showHandled ? s.handledEmpty : s.openEmpty}</p>
          ) : (
            <ol className="report-list" aria-label={s.tabsLabel}>
              {reports.map(renderReport)}
            </ol>
          )}
        </div>
      </section>
    </div>
  );
}
