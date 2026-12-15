"use client";

import { useId, useState, type FormEvent } from "react";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * One field for a code (the six digits from an authenticator app, or a backup code) and a button. `onSubmit` returns an
 * error sentence, or null when it worked; the form shows the sentence under the field and keeps what was typed.
 */
export default function CodeForm({
  label,
  hint,
  submitLabel,
  onSubmit,
  autoFocus = false,
  danger = false,
}: {
  label?: string;
  hint?: string;
  submitLabel: string;
  onSubmit: (code: string) => Promise<string | null>;
  autoFocus?: boolean;
  danger?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || code.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      setError(await onSubmit(code.trim()));
    } catch (failure) {
      console.error("Second factor error:", failure);
      setError(t.secondFactor.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="factor-form" onSubmit={submit} noValidate>
      <label htmlFor={id}>{label ?? t.secondFactor.code}</label>
      <input
        id={id}
        type="text"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        inputMode="text"
        autoComplete="one-time-code"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={32}
        autoFocus={autoFocus}
        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
        aria-invalid={error ? true : undefined}
      />
      <p id={`${id}-hint`} className="factor-hint">
        {hint ?? t.secondFactor.codeHint}
      </p>
      {error && (
        <p id={`${id}-error`} className="inline-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className={danger ? "btn btn-danger btn-sm" : "btn btn-sm"} disabled={busy || code.trim() === ""}>
        {busy ? t.secondFactor.checking : submitLabel}
      </button>
    </form>
  );
}
