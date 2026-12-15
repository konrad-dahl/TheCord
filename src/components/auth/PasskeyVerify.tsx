"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { PasskeyCancelled, verifyWithPasskey } from "@/lib/second-factor-client";
import { factorMessage } from "./second-factor-errors";
import { usePasskeySupport } from "./usePasskeySupport";

/** The button that shows a passkey as the second step. `onVerified` runs once the server has given the session its proof. */
export default function PasskeyVerify({ onVerified }: { onVerified: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = usePasskeySupport();

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const reply = await verifyWithPasskey();
      if (!reply.ok) return setError(factorMessage(t, reply));
      onVerified();
    } catch (failure) {
      setError(failure instanceof PasskeyCancelled ? t.secondFactor.passkeyCancelled : t.secondFactor.failed);
    } finally {
      setBusy(false);
    }
  };

  if (!supported) return <p className="settings-lead">{t.secondFactor.passkeyUnsupported}</p>;
  return (
    <div className="factor-block">
      <button type="button" className="btn btn-secondary btn-sm" onClick={run} disabled={busy}>
        {busy ? t.secondFactor.passkeyWaiting : t.secondFactor.usePasskey}
      </button>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
