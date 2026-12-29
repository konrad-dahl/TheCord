"use client";

import { useId, useState, type FormEvent } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";
import { PasskeyCancelled, createPasskey, post } from "@/lib/second-factor-client";
import { factorMessage } from "./second-factor-errors";
import { usePasskeySupport } from "./usePasskeySupport";

/**
 * Name a passkey and register it: options from the server, the browser's dialog, the answer back to the server. A person who
 * already has a second step and showed it more than ten minutes ago is asked for it first.
 */
export default function PasskeyAdd({ onAdded }: { onAdded: (name: string) => void }) {
  const { t } = useI18n();
  const id = useId();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = usePasskeySupport();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (busy || !trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const options = await post<Parameters<typeof createPasskey>[0]>("/passkeys/register/options", {}, fetchWithReverification);
      if (!options.ok) return setError(factorMessage(t, options));
      const credential = await createPasskey(options.data);
      const done = await post("/passkeys/register/verify", { name: trimmed, credential }, fetchWithReverification);
      if (!done.ok) return setError(factorMessage(t, done));
      setName("");
      onAdded(trimmed);
    } catch (failure) {
      setError(failure instanceof PasskeyCancelled ? t.secondFactor.passkeyCancelled : t.secondFactor.failed);
    } finally {
      setBusy(false);
    }
  };

  if (!supported) return <p className="sf-hint">{t.secondFactor.passkeyUnsupported}</p>;

  return (
    <form className="sf-form" onSubmit={submit} noValidate>
      <label htmlFor={id}>{t.secondFactor.passkeyName}</label>
      <input
        id={id}
        type="text"
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder={t.secondFactor.passkeyNamePlaceholder}
        maxLength={40}
        autoComplete="off"
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && (
        <p id={`${id}-error`} className="inline-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn sf-submit" disabled={busy || name.trim() === ""}>
        {busy ? t.secondFactor.passkeyWaiting : t.secondFactor.passkeyAdd}
      </button>
    </form>
  );
}
