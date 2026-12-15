"use client";

import { useId, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * Shows the recovery key once and does not let the set-up finish until the person has confirmed that losing every device and the
 * key loses the history: the button is off until the box is ticked, and `onConfirm` is only ever called with `true` (the engine and
 * the server each refuse anything else).
 */
export default function RecoveryKeySetup({ recoveryKey, onConfirm, error }: { recoveryKey: string; onConfirm: (acknowledged: true) => Promise<void>; error?: string | null }) {
  const { t } = useI18n();
  const s = t.e2ee;
  const id = useId();
  const [acknowledged, setAcknowledged] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(recoveryKey);
      setCopied(true);
    } catch {
      // The key is on screen to be written down; a refused clipboard is no loss.
    }
  };
  const confirm = async () => {
    if (!acknowledged) return setAsked(true);
    setBusy(true);
    try {
      await onConfirm(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="factor-block e2ee-recovery">
      <h3 className="settings-subheading">{s.recoveryTitle}</h3>
      <p className="settings-lead">{s.recoveryLead}</p>
      <p className="e2ee-warning" role="note">
        {s.recoveryWarning}
      </p>
      <p className="factor-key">
        <span id={`${id}-label`}>{s.recoveryKeyLabel}</span> <code aria-labelledby={`${id}-label`}>{recoveryKey}</code>
      </p>
      <div className="factor-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={copy}>
          {copied ? s.recoveryCopied : s.recoveryCopy}
        </button>
      </div>
      <label className="e2ee-ack" htmlFor={`${id}-ack`}>
        <input id={`${id}-ack`} type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} aria-describedby={asked && !acknowledged ? `${id}-need` : undefined} />
        <span>{s.recoveryAck}</span>
      </label>
      {asked && !acknowledged && (
        <p id={`${id}-need`} className="inline-error" role="alert">
          {s.recoveryAckRequired}
        </p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn btn-sm" onClick={confirm} disabled={busy} aria-disabled={!acknowledged}>
        {busy ? s.recoveryWorking : s.recoveryConfirm}
      </button>
    </div>
  );
}
