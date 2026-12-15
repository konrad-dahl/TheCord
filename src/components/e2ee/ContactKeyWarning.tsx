"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import type { ContactStatus } from "@/lib/e2ee/engine";

/**
 * What a person sees when a contact's identity key is not the one first seen: both safety numbers, and the choice to accept the
 * new key. Until it is accepted nothing is added for that person (the engine refuses with KeyChangedError). Renders nothing for a key
 * that has not changed.
 */
export default function ContactKeyWarning({ name, contact, onAccept, onKeep }: { name: string; contact: ContactStatus; onAccept: () => Promise<void>; onKeep?: () => void }) {
  const { t } = useI18n();
  const s = t.e2ee;
  const [busy, setBusy] = useState(false);
  if (contact.status !== "changed") return null;
  return (
    <div className="factor-block e2ee-warning-box" role="alert">
      <h3 className="settings-subheading">{s.contactChangedTitle(name)}</h3>
      <p className="settings-lead">{s.contactChangedLead}</p>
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
      <div className="factor-actions">
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onAccept();
            } finally {
              setBusy(false);
            }
          }}
        >
          {s.contactAccept}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onKeep}>
          {s.contactKeep}
        </button>
      </div>
    </div>
  );
}
