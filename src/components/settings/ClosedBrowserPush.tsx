"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { disablePush, enablePush, pushOn, pushSupported } from "@/lib/push-client";

/**
 * The switch for alerts while TheCord is closed, on the settings page while the encryption switch is on. The alert says the same two
 * words for everyone and holds no sender, text or channel name (the server has none of them); the person opens TheCord to read.
 */
export default function ClosedBrowserPush() {
  const { t, lang } = useI18n();
  const [state, setState] = useState<"checking" | "off" | "on" | "unsupported">("checking");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    // The browser is asked after the first paint (this page is drawn on the server too), and the answer arrives later
    void (async () => {
      const next = pushSupported() ? ((await pushOn()) ? "on" : "off") : "unsupported";
      if (alive) setState(next);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const turnOn = async () => {
    setBusy(true);
    setProblem(null);
    const result = await enablePush(lang);
    setBusy(false);
    if (result === "on") setState("on");
    else setProblem(result === "denied" ? t.notifications.closedDenied : result === "unavailable" ? t.notifications.closedUnavailable : t.notifications.closedFailed);
  };

  const turnOff = async () => {
    setBusy(true);
    setProblem(null);
    const done = await disablePush();
    setBusy(false);
    if (done) setState("off");
    else setProblem(t.notifications.closedFailed);
  };

  if (state === "checking") return null;
  return (
    <>
      <h3 className="settings-subheading">{t.notifications.closedTitle}</h3>
      <p className="gdpr-text">{state === "unsupported" ? t.notifications.closedUnsupported : t.notifications.closedText}</p>
      {state !== "unsupported" && (
        <p className="gdpr-text" role="status">
          {state === "on" ? t.notifications.closedOn : t.notifications.closedOff}
        </p>
      )}
      {problem && (
        <p className="inline-error" role="alert">
          {problem}
        </p>
      )}
      {state === "off" && (
        <button type="button" className="btn btn-secondary" onClick={turnOn} disabled={busy}>
          {t.notifications.closedEnable}
        </button>
      )}
      {state === "on" && (
        <button type="button" className="btn btn-secondary" onClick={turnOff} disabled={busy}>
          {t.notifications.closedDisable}
        </button>
      )}
    </>
  );
}
