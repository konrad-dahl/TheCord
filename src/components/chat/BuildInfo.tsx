"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { codeCheckText } from "@/i18n/build-check";
import { pathTo } from "@/site/routes";
import { BUILD_VERIFICATION_URL, README_BUILD_KEY, README_BUILD_KEY_URL } from "@/lib/build-key";
import { useBuildPin } from "@/lib/build-pin";

/**
 * Which signed build this browser pinned (sequence, commit), the fingerprint of the key it was checked against, and where to
 * compare both outside the server: the README's copy of the key and docs/build-verification.md. It is a button in the header of the chat's own address that
 * opens a panel, since a warning is BuildGuard's to give and this is for whoever wants to look. Pressing the button in it compares the
 * pinned key with the README's copy and says so when they differ. Nothing is shown while the worker has pinned no build, and
 * nothing runs but on the worker's message and the press.
 */
export default function BuildInfo() {
  const { t, lang } = useI18n();
  const pin = useBuildPin();
  const [checked, setChecked] = useState<"match" | "mismatch" | null>(null);
  const box = useRef<HTMLDetailsElement>(null);

  // It hangs over the page, so a press outside it closes it, as every menu here does
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (box.current?.open && !box.current.contains(event.target as Node)) box.current.open = false;
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !box.current?.open) return;
    event.stopPropagation();
    box.current.open = false;
    box.current.querySelector("summary")?.focus();
  };

  if (!pin) return null;
  const copy = t.buildInfo;
  const commit = pin.commit ?? null;
  return (
    <details ref={box} className="build-info" data-build-info onKeyDown={onKeyDown}>
      <summary title={copy.summary}>
        <Icon name="shield" size={20} />
        <span className="sr-only">{copy.summary}</span>
      </summary>
      <div className="build-info-panel">
        <p className="build-info-name">{copy.summary}</p>
        {/* What was pinned, then what to do with it */}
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
      </div>
    </details>
  );
}
