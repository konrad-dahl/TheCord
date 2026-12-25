"use client";

import { useState } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { codeCheckText } from "@/i18n/build-check";
import { pathTo } from "@/site/routes";
import { BUILD_VERIFICATION_URL, README_BUILD_KEY, README_BUILD_KEY_URL } from "@/lib/build-key";
import { useBuildPin } from "@/lib/build-pin";

/**
 * Which signed build this browser pinned (sequence, commit), the fingerprint of the key it was checked against, and where to
 * compare both outside the server: the README's copy of the key and docs/build-verification.md. Pressing the button compares the
 * pinned key with the README's copy and says so when they differ. Nothing is shown while the worker has pinned no build, and
 * nothing runs but on the worker's message and the press.
 */
export default function BuildInfo() {
  const { t, lang } = useI18n();
  const pin = useBuildPin();
  const [checked, setChecked] = useState<"match" | "mismatch" | null>(null);
  if (!pin) return null;
  const copy = t.buildInfo;
  const commit = pin.commit ?? null;
  return (
    <details className="build-info" data-build-info>
      <summary>
        <Icon name="check" size={13} />
        <span className="build-info-name">{copy.summary}</span>
        {commit && <code>{commit.slice(0, 7)}</code>}
        <span className="build-info-toggle">
          {copy.details} <Icon name="chevron-down" size={13} />
        </span>
      </summary>
      {/* One row on a wide screen: what was pinned, then what to do with it */}
      <div className="build-info-row">
        <dl>
          <div>
            <dt>{copy.sequence}</dt>
            <dd data-build-info-sequence>
              <code>{pin.sequence}</code>
            </dd>
          </div>
          <div>
            <dt>{copy.commit}</dt>
            <dd data-build-info-commit>{commit ? <code>{commit}</code> : copy.noCommit}</dd>
          </div>
          <div>
            <dt>{copy.fingerprint}</dt>
            <dd data-build-info-fingerprint>
              <code>{pin.key}</code>
            </dd>
          </div>
        </dl>
        <div className="build-info-actions">
          {pin.publicKey !== undefined && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setChecked(pin.publicKey === README_BUILD_KEY ? "match" : "mismatch")}>
              {copy.check}
            </button>
          )}
          <a href={README_BUILD_KEY_URL} target="_blank" rel="noopener noreferrer">
            {copy.readmeLink}
            <span className="sr-only"> {copy.opensInNewTab}</span>
          </a>
          <a href={BUILD_VERIFICATION_URL} target="_blank" rel="noopener noreferrer">
            {copy.docsLink}
            <span className="sr-only"> {copy.opensInNewTab}</span>
          </a>
          {/* The page on the main origin that says who checks the code from outside; the chat origin sends the address there */}
          <a href={pathTo(lang, "codeCheck")} target="_blank" rel="noopener noreferrer" data-build-info-check>
            {codeCheckText[lang].stripLink}
            <span className="sr-only"> {copy.opensInNewTab}</span>
          </a>
        </div>
      </div>
      {/* The answer to the comparison takes the explanation's place, so the row above it stays where it is */}
      {checked === null && <p>{copy.how}</p>}
      {checked === "match" && (
        <p role="status" className="build-info-match" data-build-info-result="match">
          <Icon name="check" size={13} /> {copy.match}
        </p>
      )}
      {checked === "mismatch" && (
        <p role="alert" className="build-info-warning" data-build-info-result="mismatch">
          <strong>{copy.mismatchTitle}</strong> {copy.mismatchBody}
        </p>
      )}
    </details>
  );
}
