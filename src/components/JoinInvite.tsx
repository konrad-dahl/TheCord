"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { inviteCodeFrom } from "@/site/invite";
import { pathTo } from "@/site/routes";

/**
 * Joins a server from a pasted invite link or code: the code is taken out of the text and the invite page does the
 * rest (it adds the person as a guest and opens the server, or says the invite does not work). `quiet` draws the
 * button as a secondary one, for a screen where another button is the main action.
 */
export default function JoinInvite({ autoFocus = false, quiet = false }: { autoFocus?: boolean; quiet?: boolean }) {
  const router = useRouter();
  const { lang, t } = useI18n();
  const id = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const code = inviteCodeFrom(value);
    if (!code) {
      setError(t.servers.joinInvalid);
      return;
    }
    setError(null);
    startTransition(() => router.push(pathTo(lang, "invite", { code })));
  };

  return (
    <form className="join-form" onSubmit={submit} noValidate>
      <label htmlFor={id}>{t.servers.joinLabel}</label>
      <div className="join-row">
        <input
          id={id}
          type="text"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={t.servers.joinPlaceholder}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={pending}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <button type="submit" className={quiet ? "btn btn-secondary" : "btn"} disabled={pending}>
          {t.servers.join}
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} className="inline-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
