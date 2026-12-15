"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { useBlocks } from "./BlocksProvider";

/** The question under a person or a message before a block: what it does, and the two buttons. The block is made on Block. */
export default function BlockPrompt({ userId, name, onDone }: { userId: string; name: string; onDone: () => void }) {
  const { t } = useI18n();
  const { block } = useBlocks();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setPending(true);
    setError(null);
    const failure = await block(userId);
    setPending(false);
    if (failure) setError(failure);
    else onDone();
  };

  return (
    <div
      className="safety-form"
      role="group"
      aria-label={t.safety.confirmBlock(name)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDone();
        }
      }}
    >
      <p className="safety-title">{t.safety.confirmBlock(name)}</p>
      <p className="safety-text">{t.safety.blockExplain}</p>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="safety-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDone} disabled={pending} autoFocus>
          {t.common.cancel}
        </button>
        <button type="button" className="btn btn-danger btn-sm" onClick={() => void submit()} disabled={pending}>
          {pending ? t.safety.blocking : t.safety.blockConfirm}
        </button>
      </div>
    </div>
  );
}
