"use client";

import { useId, useState } from "react";
import Icon from "@/components/Icon";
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
  // Made and handed over on the device: the key goes into a text file and nowhere else
  const save = () => {
    const url = URL.createObjectURL(new Blob([s.recoveryFile(recoveryKey)], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "thecord-recovery-key.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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
      <span className="state-icon" aria-hidden="true">
        <Icon name="key" size={28} />
      </span>
      <h3 className="settings-subheading">{s.recoveryTitle}</h3>
      <p className="settings-lead">{s.recoveryLead}</p>
      <div className="recovery-key">
        <div className="recovery-key-head">
          <span id={`${id}-label`}>{s.recoveryKeyLabel}</span>
          <div className="recovery-key-ways">
            <button type="button" className="btn btn-secondary btn-sm" onClick={copy}>
              {copied && <Icon name="check" />}
              {copied ? s.recoveryCopied : s.recoveryCopy}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={save}>
              {s.recoverySave}
            </button>
          </div>
        </div>
        {/* In its groups of five, so that nobody loses the place when it is written down; as text it is the key and nothing else */}
        <code aria-labelledby={`${id}-label`}>
          {recoveryKey.split(/(?<=-)/).map((group, index) => (
            <span key={index}>{group}</span>
          ))}
        </code>
      </div>
      <p className="e2ee-warning" role="note">
        {s.recoveryWarning}
      </p>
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
      <button type="button" className="btn" onClick={confirm} disabled={busy} aria-disabled={!acknowledged}>
        {busy ? s.recoveryWorking : s.recoveryConfirm}
      </button>
    </div>
  );
}
