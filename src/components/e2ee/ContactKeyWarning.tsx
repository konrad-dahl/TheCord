"use client";

import { useMemo, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import type { ContactStatus } from "@/lib/e2ee/engine";
import { qrSvg } from "@/lib/second-factor/qr";

/**
 * What a person sees when a contact's identity key is not the one first seen: both safety numbers, the code of the new one, and the
 * choice to accept the new key, either after comparing the numbers (`onAccept(true)`, which also marks the key as verified) or
 * without (`onAccept(false)`). Until it is accepted nothing is added for that person (the engine refuses with KeyChangedError).
 * When the key changed again while the person compared, `onAccept` answers "moved" and gives the new `contact`: the page says so, since
 * the number they compared is not the one it shows now. Renders nothing for a key that has not changed.
 */
export default function ContactKeyWarning({ name, contact, onAccept, onKeep }: { name: string; contact: ContactStatus; onAccept: (verified: boolean) => Promise<void | "moved">; onKeep?: () => void }) {
  const { t } = useI18n();
  const s = t.e2ee;
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState(false);
  const svg = useMemo(() => qrSvg(contact.qr), [contact.qr]);
  const accept = async (verified: boolean) => {
    setBusy(true);
    try {
      setMoved((await onAccept(verified)) === "moved");
    } finally {
      setBusy(false);
    }
  };
  if (contact.status !== "changed") return null;
  return (
    <div className="factor-block e2ee-warning-box" role="alert">
      <h3 className="settings-subheading">{s.contactChangedTitle(name)}</h3>
      <p className="settings-lead">{s.contactChangedLead}</p>
      {moved && <p className="inline-error">{s.contactChangedAgain}</p>}
      <dl className="e2ee-numbers">
        <dt>{s.contactOld}</dt>
        <dd>
          <code>{contact.previousSafetyNumber}</code>
        </dd>
        <dt>{s.contactNew}</dt>
        <dd>
          <code>{contact.safetyNumber}</code>
        </dd>
      </dl>
      <div className="factor-qr" role="img" aria-label={s.safetyQrLabel} dangerouslySetInnerHTML={{ __html: svg }} />
      <p className="settings-lead">{s.contactCompare(name)}</p>
      <div className="factor-actions">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void accept(true)}>
          {s.contactAcceptVerified}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void accept(false)}>
          {s.contactAccept}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onKeep}>
          {s.contactKeep}
        </button>
      </div>
    </div>
  );
}
