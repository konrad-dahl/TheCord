"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { withStepUp } from "@/lib/reverify-client";
import { identityMessage } from "./identity-errors";
import type { IdentityClient, Subscribe } from "./types";

/**
 * On a device that holds the identity: the person types the code the new device shows. How many devices wait is read when the page opens
 * and again when the stream says a request arrived (`e2ee.enrolment.requested`): nothing here asks on a timer. `onApproved` runs once a
 * device was certified, so the page can add it to the conversations this device holds.
 */
export default function ApproveDevice({ client, subscribe, onApproved }: { client: IdentityClient; subscribe?: Subscribe; onApproved?: () => void }) {
  const { t } = useI18n();
  const s = t.e2ee;
  const id = useId();
  const [waiting, setWaiting] = useState(0);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let live = true;
    const count = () =>
      client.waitingEnrolments().then(
        (list) => live && setWaiting(list.length),
        () => live && setWaiting(0),
      );
    void count();
    const stop = subscribe?.((event) => {
      if (event.type === "e2ee.enrolment.requested") void count();
    });
    return () => {
      live = false;
      stop?.();
    };
  }, [client, subscribe]);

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
      setWaiting((n) => Math.max(0, n - 1));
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
