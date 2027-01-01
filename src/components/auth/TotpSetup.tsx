"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";
import { post } from "@/lib/second-factor-client";
import BackupCodes from "./BackupCodes";
import CodeForm from "./CodeForm";
import { FactorSteps } from "./FactorCard";
import { factorMessage } from "./second-factor-errors";

type Setup = { secret: string; spacedSecret: string; otpauthUrl: string; qrSvg: string };

const STEPS = 2;

/**
 * Enrolling an authenticator app in two steps: ask for a secret and show it as a QR code and as a key to type, with the
 * field for the first code from the app beside it (step 1), then show the ten backup codes once (step 2). `onDone` runs
 * after the person says the codes are saved, and `onStarted` when the secret has been made (the page can then drop whatever
 * offered another way in). A person who already has a second step and showed it
 * more than ten minutes ago is asked for it first.
 */
export default function TotpSetup({ onDone, onCancel, onStarted }: { onDone: () => void; onCancel?: () => void; onStarted?: () => void }) {
  const { t } = useI18n();
  const s = t.secondFactor;
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const start = async () => {
    setBusy(true);
    setError(null);
    const reply = await post<Setup>("/totp/setup", {}, fetchWithReverification);
    setBusy(false);
    if (!reply.ok) return setError(factorMessage(t, reply));
    setSetup(reply.data);
    onStarted?.();
  };

  const copyKey = async () => {
    if (!setup) return;
    try {
      await navigator.clipboard.writeText(setup.secret);
      setCopied(true);
    } catch {
      // The key is on screen to be typed; a refused clipboard is no loss.
    }
  };

  if (codes) return <BackupCodes codes={codes} onSaved={onDone} step={{ current: 2, total: STEPS }} />;

  if (!setup) {
    return (
      <div className="sf-stack">
        <p className="sf-lead">{s.totpIntro}</p>
        <p className="sf-hint">{s.totpNone}</p>
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <div className="sf-actions">
          <button type="button" className="btn sf-submit" onClick={start} disabled={busy}>
            {s.totpSetup}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="sf-stack">
      <FactorSteps current={1} total={STEPS} label={s.step(1, STEPS)} />
      <div className="sf-section-head">
        <h3 className="sf-subtitle">{s.totpScanTitle}</h3>
        <p className="sf-lead">{s.totpScan}</p>
      </div>
      <div className="sf-totp">
        <div className="sf-totp-qr">
          {/* The picture is made by our own server (src/lib/second-factor/qr.ts) from numbers and path commands only */}
          <div className="factor-qr" role="img" aria-label={s.totpQrLabel} dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
        </div>
        <div className="sf-key">
          <p className="sf-hint">{s.totpKeyLead}</p>
          <div className="sf-label-row">
            <span className="sf-key-label">{s.totpKey}</span>
            <button type="button" className="sf-link" onClick={copyKey}>
              {copied ? s.totpKeyCopied : s.totpKeyCopy}
            </button>
          </div>
          <p className="factor-key">
            <code>{setup.spacedSecret}</code>
          </p>
        </div>
        <div className="sf-totp-confirm">
          <CodeForm
            autoFocus
            allowBackup={false}
            submitLabel={s.confirm}
            onSubmit={async (code) => {
              const reply = await post<{ backupCodes: string[] }>("/totp/confirm", { code }, fetchWithReverification);
              if (!reply.ok) return factorMessage(t, reply);
              setCodes(reply.data.backupCodes);
              return null;
            }}
          />
          {onCancel && (
            <button type="button" className="btn btn-ghost" onClick={onCancel}>
              {s.totpCancel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
