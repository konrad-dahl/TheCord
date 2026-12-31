import { ServerNameText } from "@/components/chat/SealedNames";
import Link from "next/link";
import Icon from "@/components/Icon";
import LocalTime from "@/components/LocalTime";
import HandleReportButton from "@/components/reports/HandleReportButton";
import { getT, type Lang } from "@/i18n/dictionary";
import type { ReportRow } from "@/lib/reports";
import type { ReportsOk } from "@/lib/chat-page-data/types";
import { pathTo } from "@/site/routes";

/** What a person who may not read a queue sees: the same page whether or not the queue holds anything. */
export function ReportsNoAccess({ lang, site }: { lang: Lang; site: boolean }) {
  const { t } = getT(lang);
  const s = t.safety;
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="lock" size={24} />
        </span>
        <h1 className="state-title">{s.noAccessTitle}</h1>
        <p className="state-text">{site ? s.siteNoAccessText : s.noAccessText}</p>
        <Link href={pathTo(lang, "servers")} className="btn">
          {t.common.yourServers}
        </Link>
      </div>
    </div>
  );
}

/**
 * A queue of reports, drawn from its data (lib/chat-page-data/reports): the old page and the chat client draw this one body. The
 * two tabs are links (`?show=handled`), so the address of each tab is the tab's own.
 */
export default function ReportsView({ lang, data }: { lang: Lang; data: ReportsOk }) {
  const { t } = getT(lang);
  const s = t.safety;
  const { serverId, serverName, showHandled, reports } = data;
  const here = serverId ? pathTo(lang, "serverReports", { id: serverId }) : pathTo(lang, "siteReports");
  const nameOf = (name: string | null) => (name === null ? s.deletedUser : name);

  const renderReport = (report: ReportRow) => (
    <li key={report.id} className="report-item">
      <p className="report-head">
        <span className="report-reason">{s.reasons[report.reason] ?? report.reason}</span>
        <span className="report-kind">{report.kind === "message" ? s.reportedMessage : report.ownerOfServerId ? s.reportedOwnerKind : s.reportedPersonKind}</span>
      </p>
      <dl className="audit-fields">
        <div>
          <dt>{s.reportedPerson}</dt>
          <dd>{nameOf(report.target?.name ?? null)}</dd>
        </div>
        {report.ownerOfServerId && (
          // The site's owner is not in the server and may not see its name: the id is what the report holds
          <div>
            <dt>{s.reportedServerId}</dt>
            <dd>
              <code>{report.ownerOfServerId}</code>
            </dd>
          </div>
        )}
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
        <p className="eyebrow">{serverId ? data.nameSealed ? <ServerNameText plain="" sealed /> : serverName : s.siteReportsLink}</p>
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
