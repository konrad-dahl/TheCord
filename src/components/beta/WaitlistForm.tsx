"use client";

import { useId, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import RichText from "@/site/RichText";

type Status = "idle" | "sending" | "done" | "invalid" | "consent" | "failed";

/**
 * The newsletter sign-up of the closed beta: one email field, one consent line and a short call to action. It posts to
 * /api/waitlist and says the same thing whether or not the address was there before. The field called `website` is a trap
 * for programs that fill in every input: a person never sees it, and a request that carries a value in it is thanked and dropped.
 */
export default function WaitlistForm() {
  const { lang, t } = useI18n();
  const id = useId();
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [trap, setTrap] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const text = t.landing.beta;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (status === "sending") return;
    if (!consent) return setStatus("consent");
    setStatus("sending");
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, lang, consent: true, website: trap }),
      });
      // TheCord opened while this page was up: the page itself shows the way in now
      if (response.status === 410) return window.location.reload();
      setStatus(response.ok ? "done" : response.status === 400 ? "invalid" : "failed");
    } catch {
      setStatus("failed");
    }
  };

  if (status === "done") {
    return (
      <p className="waitlist-done" role="status">
        {text.done}
      </p>
    );
  }

  const message = status === "invalid" ? text.invalid : status === "consent" ? text.needConsent : status === "failed" ? text.failed : null;

  return (
    <form className="waitlist-form" onSubmit={submit} noValidate>
      <h2 className="waitlist-title">{text.title}</h2>
      <div className="form-field">
        <label htmlFor={`${id}-email`}>{text.emailLabel}</label>
        <input
          id={`${id}-email`}
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={254}
          placeholder={text.emailPlaceholder}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={status === "invalid"}
          aria-describedby={message ? `${id}-message` : undefined}
          required
        />
      </div>
      <div className="waitlist-trap" aria-hidden="true">
        <label htmlFor={`${id}-website`}>Website</label>
        <input id={`${id}-website`} name="website" type="text" tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} />
      </div>
      <label className="terms-check" htmlFor={`${id}-consent`}>
        <input id={`${id}-consent`} type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>
          <RichText lang={lang} text={text.consent} />
        </span>
      </label>
      <p id={`${id}-message`} className="waitlist-message" role="alert">
        {message}
      </p>
      <button type="submit" className="btn" disabled={status === "sending"}>
        {status === "sending" ? text.sending : text.submit}
      </button>
    </form>
  );
}
