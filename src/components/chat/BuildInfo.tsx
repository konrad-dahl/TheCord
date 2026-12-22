"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { BUILD_VERIFICATION_URL, README_BUILD_KEY, README_BUILD_KEY_URL } from "@/lib/build-key";
import { useBuildPin } from "@/lib/build-pin";

/**
 * Which signed build this browser pinned (sequence, commit), the fingerprint of the key it was checked against, and where to
 * compare both outside the server: the README's copy of the key and docs/build-verification.md. Pressing the button compares the
 * pinned key with the README's copy and says so when they differ. Nothing is shown while the worker has pinned no build, and
 * nothing runs but on the worker's message and the press.
 */
export default function BuildInfo() {
  const { t } = useI18n();
  const pin = useBuildPin();
  const [checked, setChecked] = useState<"match" | "mismatch" | null>(null);
  if (!pin) return null;
  const copy = t.buildInfo;
  const commit = pin.commit ?? null;
  return (
    <details className="build-info" data-build-info>
      <summary>
        {copy.summary(pin.sequence, commit ? commit.slice(0, 7) : null)}
      </summary>
      <dl>
        <dt>{copy.sequence}</dt>
        <dd data-build-info-sequence>{pin.sequence}</dd>
        <dt>{copy.commit}</dt>
        <dd data-build-info-commit>{commit ? <code>{commit}</code> : copy.noCommit}</dd>
        <dt>{copy.fingerprint}</dt>
        <dd data-build-info-fingerprint>
          <code>{pin.key}</code>
        </dd>
      </dl>
      <p>{copy.how}</p>
      <p className="build-info-links">
        <a href={README_BUILD_KEY_URL} target="_blank" rel="noopener noreferrer">
          {copy.readmeLink}
        </a>{" "}
        <a href={BUILD_VERIFICATION_URL} target="_blank" rel="noopener noreferrer">
          {copy.docsLink}
        </a>{" "}
        {copy.opensInNewTab}
      </p>
      {pin.publicKey !== undefined && (
        <button type="button" className="btn" onClick={() => setChecked(pin.publicKey === README_BUILD_KEY ? "match" : "mismatch")}>
          {copy.check}
        </button>
      )}
      {checked === "match" && (
        <p role="status" data-build-info-result="match">
          {copy.match}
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
