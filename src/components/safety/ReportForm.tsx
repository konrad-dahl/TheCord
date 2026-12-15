"use client";

import { useId, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { REPORT_NOTE_MAX, REPORT_REASONS, type ReportReasonKey } from "@/lib/moderation";

/** What is being reported: a channel message, a direct message, or a person (from a server's member list). */
export type ReportTarget =
  | { kind: "message"; messageId: string }
  | { kind: "directMessage"; messageId: string }
  | { kind: "user"; userId: string; serverId?: string | null };

/**
 * The form to report a message or a person: a reason from the short list, an optional line and the send button. It says
 * who will read the report (the server's owner and moderators, or the site's owner for a direct message) and that the
 * reported person is told nothing. It sits under the message or the member it is about, and a sent report is replaced by a
 * one-line thanks that the person closes.
 */
export default function ReportForm({ target, title, onDone }: { target: ReportTarget; title: string; onDone: () => void }) {
  const { t, err } = useI18n();
  const id = useId();
  const [reason, setReason] = useState<ReportReasonKey>("HARASSMENT");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Who reads it: a direct message and a person met in a conversation go to the site's owner, anything in a server to its moderators
  const readers = target.kind === "directMessage" ? "siteOwner" : target.kind === "user" && !target.serverId ? "siteOwnerPerson" : "server";

  const send = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ ...target, reason, ...(note.trim() && { note: note.trim() }) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? err(data.error) : t.safety.reportFailed);
        return;
      }
      setSent(true);
    } catch {
      setError(t.safety.reportFailed);
    } finally {
      setPending(false);
    }
  };

  if (sent) {
    return (
      <div className="safety-form" role="status">
        <p className="safety-text">{t.safety.reportSent}</p>
        <div className="safety-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onDone} autoFocus>
            {t.common.close}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="safety-form"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDone();
        }
      }}
    >
      <p className="safety-title">{title}</p>
      <div className="safety-field">
        <label htmlFor={`${id}-reason`}>{t.safety.reasonLabel}</label>
        <select id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value as ReportReasonKey)} autoFocus>
          {REPORT_REASONS.map((key) => (
            <option key={key} value={key}>
              {t.safety.reasons[key]}
            </option>
          ))}
        </select>
      </div>
      <div className="safety-field">
        <label htmlFor={`${id}-note`}>{t.safety.noteLabel}</label>
        <input
          id={`${id}-note`}
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={REPORT_NOTE_MAX}
          placeholder={t.safety.notePlaceholder}
          autoComplete="off"
        />
      </div>
      <p className="safety-text">
        {readers === "siteOwner" ? t.safety.reportToSiteOwner : readers === "siteOwnerPerson" ? t.safety.reportPersonToSiteOwner : t.safety.reportInServer}
      </p>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="safety-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDone} disabled={pending}>
          {t.common.cancel}
        </button>
        <button type="submit" className="btn btn-sm btn-danger" disabled={pending}>
          {pending ? t.safety.sendingReport : t.safety.sendReport}
        </button>
      </div>
    </form>
  );
}
