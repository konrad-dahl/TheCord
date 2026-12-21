"use client";

import { useEffect, useId, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { useI18n } from "@/i18n/I18nProvider";

const CODE_LENGTH = 6;
const GROUP = CODE_LENGTH / 2;

/**
 * One field for a code and a button. The code from an authenticator app is six digits, drawn as six boxes over one real
 * input (so paste, the keyboard, a phone's one-time-code suggestion and a screen reader all meet an ordinary field);
 * a backup code is longer and mixed, so "Use a backup code" swaps the boxes for a plain field. `onSubmit` returns an error
 * sentence, or null when it worked; the form shows the sentence under the field and keeps what was typed.
 */
export default function CodeForm({
  label,
  hint,
  submitLabel,
  onSubmit,
  autoFocus = false,
  danger = false,
  allowBackup = true,
}: {
  label?: string;
  hint?: string;
  submitLabel: string;
  onSubmit: (code: string) => Promise<string | null>;
  autoFocus?: boolean;
  danger?: boolean;
  /** Whether the person may type a backup code instead (not while the first codes are being made). */
  allowBackup?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const switched = useRef(false);
  const [mode, setMode] = useState<"app" | "backup">("app");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(false);
  const boxes = mode === "app";

  // After the person swaps the field, the new one takes the focus (the first render keeps the page's own focus)
  useEffect(() => {
    if (switched.current) input.current?.focus();
  }, [mode]);

  const ready = boxes ? code.length === CODE_LENGTH : code.trim() !== "";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      const failure = await onSubmit(code.trim());
      setError(failure);
      // A wrong code leaves the field selected, so the next try replaces it
      if (failure) {
        input.current?.focus();
        input.current?.select();
      }
    } catch (failure) {
      console.error("Second factor error:", failure);
      setError(t.secondFactor.failed);
    } finally {
      setBusy(false);
    }
  };

  const change = (value: string) => setCode(boxes ? value.replace(/\D/g, "").slice(0, CODE_LENGTH) : value);
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (!boxes) return;
    // A pasted "123 456" or "123-456" lands as six digits, wherever the caret was
    event.preventDefault();
    change(event.clipboardData.getData("text"));
  };
  const toEnd = () => {
    const node = input.current;
    if (node && boxes) node.setSelectionRange(code.length, code.length);
  };
  const swap = () => {
    switched.current = true;
    setCode("");
    setError(null);
    setMode(boxes ? "backup" : "app");
  };

  const showHint = Boolean(hint) || !boxes;
  const described = [showHint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  const active = Math.min(code.length, CODE_LENGTH - 1);

  return (
    <form className="sf-form" onSubmit={submit} noValidate>
      <div className="sf-label-row">
        <label htmlFor={id}>{label ?? (boxes ? t.secondFactor.codeLabel : t.secondFactor.backupCodeLabel)}</label>
        {allowBackup && (
          <button type="button" className="sf-link" onClick={swap}>
            {boxes ? t.secondFactor.useBackupCode : t.secondFactor.useAppCode}
          </button>
        )}
      </div>
      {boxes ? (
        <div className="sf-code" data-focused={focused ? "" : undefined} data-invalid={error ? "" : undefined} data-busy={busy ? "" : undefined}>
          <input
            ref={input}
            id={id}
            className="sf-code-input"
            type="text"
            value={code}
            onChange={(event) => change(event.target.value)}
            onPaste={paste}
            onFocus={() => {
              setFocused(true);
              toEnd();
            }}
            onBlur={() => setFocused(false)}
            onClick={toEnd}
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="one-time-code"
            autoCorrect="off"
            spellCheck={false}
            maxLength={CODE_LENGTH}
            autoFocus={autoFocus}
            aria-describedby={described}
            aria-invalid={error ? true : undefined}
          />
          <div className="sf-code-cells" aria-hidden="true">
            {Array.from({ length: CODE_LENGTH }, (_, index) => (
              <span key={index} className="sf-code-cell" data-active={focused && index === active ? "" : undefined} data-filled={index < code.length ? "" : undefined} data-gap={index === GROUP ? "" : undefined}>
                {code[index] ?? ""}
              </span>
            ))}
          </div>
        </div>
      ) : (
        <input
          ref={input}
          id={id}
          className="sf-backup-input"
          type="text"
          value={code}
          onChange={(event) => change(event.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={32}
          placeholder="xxxxx-xxxxx"
          autoFocus={autoFocus}
          aria-describedby={described}
          aria-invalid={error ? true : undefined}
        />
      )}
      {showHint && (
        <p id={`${id}-hint`} className="sf-hint">
          {hint ?? t.secondFactor.backupCodeHint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="inline-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className={danger ? "btn btn-danger sf-submit" : "btn sf-submit"} disabled={busy || !ready}>
        {busy ? t.secondFactor.checking : submitLabel}
      </button>
    </form>
  );
}
