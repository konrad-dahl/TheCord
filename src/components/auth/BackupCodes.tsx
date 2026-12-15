"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";

/** The ten backup codes, shown once, with a copy button and the button that says they are saved. */
export default function BackupCodes({ codes, onSaved }: { codes: string[]; onSaved: () => void }) {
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
    <div className="factor-codes">
      <h3 className="settings-subheading">{t.secondFactor.backupTitle}</h3>
      <p className="settings-lead">{t.secondFactor.backupLead}</p>
      <ul className="factor-code-list">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="factor-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={copy}>
          {copied ? t.secondFactor.backupCopied : t.secondFactor.backupCopy}
        </button>
        <button type="button" className="btn btn-sm" onClick={onSaved}>
          {t.secondFactor.backupSaved}
        </button>
      </div>
    </div>
  );
}
