"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { codeCheckText } from "@/i18n/build-check";

const RUNS = "https://api.github.com/repos/konrad-dahl/TheCord/actions/workflows/outside-check.yml/runs?per_page=1&status=completed";
export const OUTSIDE_RUNS_PAGE = "https://github.com/konrad-dahl/TheCord/actions/workflows/outside-check.yml";

type Run = { run_started_at?: string; created_at?: string; conclusion?: string | null; html_url?: string };
type Look = { state: "loading" } | { state: "unreadable" } | { state: "done"; minutes: number; ok: boolean; url: string };

/**
 * The time and verdict of the newest finished outside check, read by the visitor's own browser straight from GitHub (the server
 * writes none of it, and its own policy lets this page reach GitHub's API and nothing else). A run that did not end in "success"
 * is shown as failed: the run page says whether it found a difference or could not look.
 */
export default function OutsideCheckLine() {
  const { lang } = useI18n();
  const t = codeCheckText[lang].outside;
  const [look, setLook] = useState<Look>({ state: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch(RUNS, { headers: { Accept: "application/vnd.github+json" }, signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((body: { workflow_runs?: Run[] }) => {
        const run = body.workflow_runs?.[0];
        const at = Date.parse(run?.run_started_at ?? run?.created_at ?? "");
        if (!run || !Number.isFinite(at)) return setLook({ state: "unreadable" });
        setLook({ state: "done", minutes: Math.max(0, Math.round((Date.now() - at) / 60_000)), ok: run.conclusion === "success", url: run.html_url ?? OUTSIDE_RUNS_PAGE });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setLook({ state: "unreadable" });
        void error;
      });
    return () => controller.abort();
  }, []);

  const when = look.state === "done" ? (look.minutes < 1 ? t.justNow : t.ago(look.minutes)) : "";
  return (
    <div className="code-check-outside" data-code-check-outside>
      <h2 id="code-check-outside" className="settings-heading">{t.title}</h2>
      <div className="settings-body legal-body">
        {look.state === "loading" && <p role="status">{t.loading}</p>}
        {look.state === "unreadable" && <p role="status">{t.unreadable}</p>}
        {look.state === "done" && (
          <p role="status" data-code-check-result={look.ok ? "ok" : "failed"}>
            <a href={look.url} target="_blank" rel="noopener noreferrer">
              {look.ok ? t.ok(when) : t.bad(when)}
              <span className="sr-only"> {lang === "sv" ? "(öppnas i en ny flik)" : "(opens in a new tab)"}</span>
            </a>
          </p>
        )}
        <p>
          <a href={OUTSIDE_RUNS_PAGE} target="_blank" rel="noopener noreferrer">
            {t.link}
            <span className="sr-only"> {lang === "sv" ? "(öppnas i en ny flik)" : "(opens in a new tab)"}</span>
          </a>
        </p>
        <p>{t.how}</p>
      </div>
    </div>
  );
}
