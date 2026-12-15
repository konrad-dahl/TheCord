"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { post } from "@/lib/second-factor-client";
import BackupCodes from "./BackupCodes";
import CodeForm from "./CodeForm";
import { factorMessage } from "./second-factor-errors";

type Setup = { secret: string; spacedSecret: string; otpauthUrl: string; qrSvg: string };

/**
 * Enrolling an authenticator app: ask for a secret, show it as a QR code and as a key to type, take the first code from
 * the app, then show the ten backup codes once. `onDone` runs after the person says the codes are saved.
 */
export default function TotpSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const { t } = useI18n();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    setError(null);
    const reply = await post<Setup>("/totp/setup");
    setBusy(false);
    if (!reply.ok) return setError(factorMessage(t, reply));
    setSetup(reply.data);
  };

  if (codes) return <BackupCodes codes={codes} onSaved={onDone} />;

  if (!setup) {
    return (
      <div className="factor-block">
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="btn btn-sm" onClick={start} disabled={busy}>
          {t.secondFactor.totpSetup}
        </button>
      </div>
    );
  }

  return (
    <div className="factor-block">
      <p className="settings-lead">{t.secondFactor.totpScan}</p>
      {/* The picture is made by our own server (src/lib/second-factor/qr.ts) from numbers and path commands only */}
      <div className="factor-qr" role="img" aria-label={t.secondFactor.totpQrLabel} dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
      <p className="factor-key">
        <span>{t.secondFactor.totpKey}</span> <code>{setup.spacedSecret}</code>
      </p>
      <p className="settings-lead">{t.secondFactor.totpConfirmLead}</p>
      <CodeForm
        autoFocus
        hint={t.secondFactor.codeHint}
        submitLabel={t.secondFactor.confirm}
        onSubmit={async (code) => {
          const reply = await post<{ backupCodes: string[] }>("/totp/confirm", { code });
          if (!reply.ok) return factorMessage(t, reply);
          setCodes(reply.data.backupCodes);
          return null;
        }}
      />
      {onCancel && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          {t.secondFactor.totpCancel}
        </button>
      )}
    </div>
  );
}
