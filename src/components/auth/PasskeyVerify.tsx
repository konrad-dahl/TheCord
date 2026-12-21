"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { PasskeyCancelled, verifyWithPasskey } from "@/lib/second-factor-client";
import { KeyIcon } from "./FactorCard";
import { factorMessage } from "./second-factor-errors";
import { usePasskeySupport } from "./usePasskeySupport";

/**
 * The button that shows a passkey as the second step. `onVerified` runs once the server has given the session its proof.
 * `primary` makes it the screen's main action (a person who has no authenticator app); otherwise it is the quiet second way.
 */
export default function PasskeyVerify({ onVerified, primary = false }: { onVerified: () => void; primary?: boolean }) {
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

  if (!supported) return <p className="sf-hint">{t.secondFactor.passkeyUnsupported}</p>;
  return (
    <div className="sf-stack sf-stack-tight">
      <button type="button" className={primary ? "btn sf-submit" : "btn btn-secondary sf-submit"} onClick={run} disabled={busy}>
        <KeyIcon />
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
