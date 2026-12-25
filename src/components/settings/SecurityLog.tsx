"use client";

import LocalTime from "@/components/LocalTime";
import { useI18n } from "@/i18n/I18nProvider";

export interface SecurityLogEntry {
  kind: string;
  detail: string | null;
  /** An ISO time. */
  at: string;
}

/** The person's own security events, newest first. Settings holds it; the data export holds the same list in full. */
export default function SecurityLog({ events }: { events: SecurityLogEntry[] }) {
  const { t } = useI18n();
  return (
    <div className="settings-body">
      <p className="settings-lead">{t.settings.securityLead}</p>
      {events.length === 0 ? (
        <p className="audit-empty">{t.settings.securityEmpty}</p>
      ) : (
        <ul className="blocked-list" aria-label={t.settings.securityListLabel}>
          {events.map((event, index) => {
            // A passkey's line is the name the person gave it; every other line is a short phrase that may have a translation
            const named = event.kind === "PASSKEY_ADDED" || event.kind === "PASSKEY_REMOVED";
            const detail = event.detail && !named ? (t.settings.securityPurposes[event.detail] ?? event.detail) : event.detail;
            return (
              <li key={`${event.at}-${index}`} className="blocked-item">
                <div className="blocked-text">
                  <p className="blocked-name">{t.settings.securityKinds[event.kind] ?? event.kind}</p>
                  <p className="blocked-meta">
                    <LocalTime iso={event.at} />
                    {detail ? ` · ${detail}` : ""}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
