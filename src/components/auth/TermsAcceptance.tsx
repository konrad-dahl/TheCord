"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import SignOutButton from "./SignOutButton";

/**
 * The form of the terms gate: the two ticks (the terms and the privacy policy, and being at least 13), the accept
 * button and the sign-out. It posts to /api/user/terms with the version the page showed, and on success asks the
 * server to render the same address again: the person is now through the gate, so the page they came for shows
 * (an invite link joins them there). The two documents open in a new tab, so the ticks are still there when the
 * person comes back.
 */
export default function TermsAcceptance({ version }: { version: string }) {
  const router = useRouter();
  const { lang, t } = useI18n();
  const id = useId();
  const [terms, setTerms] = useState(false);
  const [age, setAge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = saving || pending;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!terms || !age || busy) return;
    setError(null);
    setSaving(true);
    try {
      const response = await fetch("/api/user/terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version, terms, age }),
      });
      if (response.status === 409) {
        setError(t.termsGate.stale);
        startTransition(() => router.refresh());
        return;
      }
      if (!response.ok) throw new Error(`Acceptance failed: ${response.status}`);
      startTransition(() => router.refresh());
    } catch (err) {
      console.error("Terms acceptance error:", err);
      setError(t.termsGate.failed);
    } finally {
      setSaving(false);
    }
  };

  const newTab = <span className="sr-only"> {t.termsGate.opensInNewTab}</span>;

  return (
    <form className="terms-form" onSubmit={submit} noValidate>
      <label className="terms-check" htmlFor={`${id}-terms`}>
        <input id={`${id}-terms`} type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
        <span>
          {t.termsGate.termsPrefix}
          <a href={pathTo(lang, "terms")} target="_blank" rel="noopener">
            {t.termsGate.termsLink}
            {newTab}
          </a>
          {t.termsGate.termsBetween}
          <a href={pathTo(lang, "privacy")} target="_blank" rel="noopener">
            {t.termsGate.privacyLink}
            {newTab}
          </a>
        </span>
      </label>

      <label className="terms-check" htmlFor={`${id}-age`}>
        <input id={`${id}-age`} type="checkbox" checked={age} onChange={(e) => setAge(e.target.checked)} />
        <span>{t.termsGate.age}</span>
      </label>

      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      <div className="terms-actions">
        <button type="submit" className="btn sf-submit" disabled={!terms || !age || busy}>
          {busy ? t.termsGate.saving : t.termsGate.accept}
        </button>
        <SignOutButton />
      </div>
    </form>
  );
}
