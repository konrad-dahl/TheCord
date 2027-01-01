"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { prfSalt } from "@/lib/e2ee/recovery";
import { withStepUp } from "@/lib/reverify-client";
import { passkeysSupported, unlockWithPasskey } from "@/lib/second-factor-client";
import { identityMessage } from "./identity-errors";
import type { IdentityClient, Subscribe } from "./types";

// A look at the answer that the network refused is made again after this long, doubling to the cap
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 30_000;

/**
 * A device that is new to a person who already has an identity: ask a device they use (a short code, answered on the user stream),
 * restore with the recovery key, restore with a passkey, or, with nothing left, start over. `onReady` runs when the device is certified.
 */
export default function NewDevice({ client, subscribe, onReady, onStartOver }: { client: IdentityClient; subscribe?: Subscribe; onReady: () => void | Promise<void>; onStartOver?: () => void }) {
  const { t } = useI18n();
  const s = t.e2ee;
  const id = useId();
  const [code, setCode] = useState<string | null>(client.state === "pending" ? "" : null);
  const [key, setKey] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The latest of what a look at the answer uses, so that the listening below is set up once. It says whether to look again shortly
  const waiting = code !== null;
  const answered = useRef(false);
  const look = useRef<() => Promise<boolean>>(async () => false);
  useEffect(() => {
    look.current = async () => {
      if (!waiting || answered.current) return false;
      try {
        if (!(await client.completeEnrolment()).done) return false;
        await onReady();
        answered.current = true;
      } catch (failure) {
        const { name, status } = failure as { name?: string; status?: number };
        // A device that wakes hears the news before its network is back
        if (name === "TypeError" || (status ?? 0) >= 500) return true;
        // Run out or withdrawn: nothing waits any more, and the button that asks is shown again
        if (status === 404) setCode(null);
        // Taken by an earlier look that the network left halfway: opening the device does the rest
        else if (name === "SetupRequiredError") {
          try {
            await onReady();
            answered.current = true;
          } catch {
            return true;
          }
        } else setError(identityMessage(t, failure, s.enrolFailed));
      }
      return false;
    };
  });

  // The answer is announced once, on the person's own stream. It is also looked for as the page opens and each time the stream does,
  // for an answer that came while this device was asleep or its page closed. One look at a time.
  useEffect(() => {
    let live = true;
    let queue: Promise<void> = Promise.resolve();
    let again: ReturnType<typeof setTimeout> | undefined;
    let wait = RETRY_MIN_MS;
    const next = () => {
      clearTimeout(again);
      queue = queue.then(async () => {
        if (!live) return;
        const failed = await look.current();
        clearTimeout(again);
        if (!live || !failed) return void (wait = RETRY_MIN_MS);
        again = setTimeout(next, wait);
        wait = Math.min(wait * 2, RETRY_MAX_MS);
      });
    };
    next();
    const stop = subscribe?.((event) => {
      if (event.type === "e2ee.enrolment.approved" || event.type === "connected") next();
    });
    return () => {
      live = false;
      clearTimeout(again);
      stop?.();
    };
  }, [subscribe]);

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      void onReady();
    } catch (failure) {
      setError(identityMessage(t, failure, fallback));
    } finally {
      setBusy(false);
    }
  };

  const ask = async () => {
    setBusy(true);
    setError(null);
    try {
      setCode((await withStepUp(() => client.requestEnrolment())).code);
      answered.current = false;
    } catch (failure) {
      setError(identityMessage(t, failure, s.enrolFailed));
    } finally {
      setBusy(false);
    }
  };

  const restore = (event: FormEvent) => {
    event.preventDefault();
    if (!key.trim()) return;
    void run(() => withStepUp(() => client.restoreWithRecoveryKey(key, { revokeOthers })), s.restoreFailed);
  };

  const restoreWithPasskey = () =>
    run(async () => {
      const status = await client.recoveryStatus();
      const unlocked = await unlockWithPasskey(await prfSalt());
      const known = status.passkeys.find((p) => p.credentialId === unlocked.credentialId);
      if (!known) throw Object.assign(new Error("No wrap for that passkey"), { name: "PasskeyWithoutPrf" });
      await withStepUp(() => client.restoreWithPasskey({ passkeyId: known.passkeyId, credentialId: known.credentialId, prfOutput: unlocked.prfOutput }, { revokeOthers }));
    }, s.restoreFailed);

  return (
    <div className="factor-block e2ee-new-device">
      <h3 className="settings-subheading">{s.enrolTitle}</h3>
      <p className="settings-lead">{s.enrolLead}</p>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      {code === null ? (
        <button type="button" className="btn btn-sm" onClick={ask} disabled={busy}>
          {s.enrolAsk}
        </button>
      ) : (
        <div className="factor-form">
          <div role="status">
            {/* A page opened again while a request waits no longer has its code: it offers a new one */}
            {code && (
              <>
                <p className="settings-lead">{s.enrolCodeLead}</p>
                <p className="e2ee-digits">
                  <code>{code}</code>
                </p>
              </>
            )}
            <p className="settings-lead">{s.enrolWaiting}</p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={ask} disabled={busy}>
            {s.enrolAgain}
          </button>
        </div>
      )}

      <form className="factor-form" onSubmit={restore} noValidate>
        <h4 className="settings-subheading">{s.restoreTitle}</h4>
        <p className="settings-lead">{s.restoreLead}</p>
        <label htmlFor={`${id}-key`}>{s.restoreKeyLabel}</label>
        <input id={`${id}-key`} type="text" value={key} onChange={(event) => setKey(event.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
        <label className="e2ee-ack" htmlFor={`${id}-revoke`}>
          <input id={`${id}-revoke`} type="checkbox" checked={revokeOthers} onChange={(event) => setRevokeOthers(event.target.checked)} />
          <span>{s.restoreRevokeOthers}</span>
        </label>
        <div className="factor-actions">
          <button type="submit" className="btn btn-sm" disabled={busy || !key.trim()}>
            {s.restoreButton}
          </button>
          {passkeysSupported() && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={restoreWithPasskey} disabled={busy}>
              {s.restorePasskey}
            </button>
          )}
        </div>
      </form>

      {onStartOver && (
        <div className="factor-block">
          <p className="settings-lead">{s.enrolStartOverLead}</p>
          <button type="button" className="btn btn-ghost btn-danger-quiet btn-sm" onClick={onStartOver} disabled={busy}>
            {s.enrolStartOver}
          </button>
        </div>
      )}
    </div>
  );
}
