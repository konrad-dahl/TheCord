"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { FactorSteps } from "./FactorCard";

/**
 * The ten backup codes, shown once, with a copy button and the button that says they are saved. `step` puts "Step 2 of 2"
 * above them when the codes are the last step of a set-up.
 */
export default function BackupCodes({ codes, onSaved, step }: { codes: string[]; onSaved: () => void; step?: { current: number; total: number } }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied(true);
    } catch {
      // The codes are on screen to be written down; a refused clipboard is no loss.
    }
  };

  return (
    <div className="sf-stack">
      {step && <FactorSteps current={step.current} total={step.total} label={t.secondFactor.step(step.current, step.total)} />}
      <div className="sf-section-head">
        <h3 className="sf-subtitle">{t.secondFactor.backupTitle}</h3>
        <p className="sf-lead">{t.secondFactor.backupLead}</p>
      </div>
      <ul className="factor-code-list">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="sf-actions">
        <button type="button" className="btn btn-secondary" onClick={copy}>
          {copied ? t.secondFactor.backupCopied : t.secondFactor.backupCopy}
        </button>
        <button type="button" className="btn" onClick={onSaved}>
          {t.secondFactor.backupSaved}
        </button>
      </div>
    </div>
  );
}
