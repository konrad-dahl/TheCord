"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import type { DeviceState } from "@/lib/e2ee/engine";
import { withStepUp } from "@/lib/reverify-client";
import { identityMessage } from "./identity-errors";
import NewDevice from "./NewDevice";
import RecoveryKeySetup from "./RecoveryKeySetup";
import type { IdentityClient, Subscribe } from "./types";

/**
 * The screen of a device that is not ready yet, by the state `open()` answered: a first device shows the recovery key and needs it
 * acknowledged, a new device asks for a certificate or restores, and a device taken out of the person's list says so. When the device
 * is ready `onReady` runs and this renders nothing. Not mounted on any page while the switch (E2EE_ENABLED) is off.
 */
export default function IdentitySetup({ client, subscribe, onReady }: { client: IdentityClient; subscribe?: Subscribe; onReady: () => void }) {
  const { t } = useI18n();
  const [state, setState] = useState<DeviceState>(client.state);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    const next = (await client.refresh()).state;
    setState(next);
    if (next === "ready") onReady();
  };
  const begin = async () => {
    setError(null);
    try {
      setRecoveryKey((await client.beginSetup()).recoveryKey);
    } catch (failure) {
      setError(identityMessage(t, failure, t.e2ee.recoveryFailed));
    }
  };

  // A first device asks for its recovery key as soon as it is shown; nothing is stored until the key is acknowledged.
  useEffect(() => {
    if (state !== "setup" || recoveryKey) return;
    let live = true;
    client.beginSetup().then(
      (made) => live && setRecoveryKey(made.recoveryKey),
      (failure) => live && setError(identityMessage(t, failure, t.e2ee.recoveryFailed)),
    );
    return () => {
      live = false;
    };
  }, [client, state, recoveryKey, t]);

  if (state === "ready") return null;
  if (state === "removed") return <p className="inline-error" role="alert">{t.e2ee.deviceRemoved}</p>;

  if (state === "setup" || recoveryKey) {
    if (!recoveryKey) return error ? <p className="inline-error" role="alert">{error}</p> : null;
    return (
      <RecoveryKeySetup
        recoveryKey={recoveryKey}
        error={error}
        onConfirm={async (acknowledged) => {
          setError(null);
          try {
            await withStepUp(() => client.completeSetup(acknowledged));
            setRecoveryKey(null);
            await refresh();
          } catch (failure) {
            setError(identityMessage(t, failure, t.e2ee.recoveryFailed));
          }
        }}
      />
    );
  }

  return <NewDevice client={client} subscribe={subscribe} onReady={() => void refresh()} onStartOver={() => void begin()} />;
}
