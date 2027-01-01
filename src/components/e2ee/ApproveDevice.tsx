"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { withStepUp } from "@/lib/reverify-client";
import { identityMessage } from "./identity-errors";
import type { IdentityClient, Subscribe } from "./types";
import { useWaitingDevices } from "./useWaitingDevices";

/**
 * On a device that holds the identity: the person types the code the new device shows. How many devices wait is `useWaitingDevices`.
 * `onApproved` runs once a device was certified, so the page can add it to the conversations this device holds. `onWaiting` is told the count, for a page that keeps
 * this form folded and has to say that somebody waits.
 */
export default function ApproveDevice({ client, subscribe, onApproved, onWaiting }: { client: IdentityClient; subscribe?: Subscribe; onApproved?: () => void; onWaiting?: (waiting: number) => void }) {
  const { t } = useI18n();
  const s = t.e2ee;
  const id = useId();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const waiting = useWaitingDevices(client, subscribe);
  useEffect(() => onWaiting?.(waiting), [onWaiting, waiting]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await withStepUp(() => client.approveEnrolment(code));
      setDone(true);
      setCode("");
      onApproved?.();
    } catch (failure) {
      setError(identityMessage(t, failure, s.approveFailed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="factor-form" onSubmit={submit} noValidate>
      <h3 className="settings-subheading">{s.approveTitle}</h3>
      <p className="settings-lead">{s.approveLead}</p>
      {waiting > 0 && <p className="factor-notice">{s.approveWaiting(waiting)}</p>}
      <label htmlFor={id}>{s.approveCodeLabel}</label>
      <input id={id} className="device-code-input" type="text" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={24} aria-describedby={error ? `${id}-error` : undefined} />
      {error && (
        <p id={`${id}-error`} className="inline-error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="factor-notice" role="status">
          {s.approveDone}
        </p>
      )}
      <button type="submit" className="btn btn-sm" disabled={busy || !code.trim()}>
        {s.approveButton}
      </button>
    </form>
  );
}
