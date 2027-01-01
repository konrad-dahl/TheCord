"use client";

import { useMemo, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import type { ContactStatus } from "@/lib/e2ee/engine";
import { qrSvg } from "@/lib/second-factor/qr";

/**
 * The safety number with a person: sixty digits in groups of five, the code to scan, and the button that says the numbers matched.
 * With `first` it is the ask of a first conversation: one line that says why to compare, with the digits behind a button so that they never
 * stand in front of the messages, and `onLater` offers to leave it for now.
 */
export default function SafetyNumber({ name, contact, onVerified, first = false, onLater }: { name: string; contact: ContactStatus; onVerified: () => Promise<void>; first?: boolean; onLater?: () => void | Promise<void> }) {
  const { t } = useI18n();
  const s = t.e2ee;
  // The picture is made here from numbers and path commands only (src/lib/second-factor/qr.ts)
  const svg = useMemo(() => qrSvg(contact.qr), [contact.qr]);
  const [opened, setOpened] = useState(false);
  const shown = opened || !first;
  return (
    <section className="factor-block e2ee-safety" aria-label={s.safetyTitle(name)}>
      <h3 className="settings-subheading">{s.safetyTitle(name)}</h3>
      <p className="settings-lead">{shown ? s.safetyLead : s.safetyFirstLead(name)}</p>
      {shown && (
        <>
          <p className="e2ee-digits">
            <code>{contact.safetyNumber}</code>
          </p>
          <div className="factor-qr" role="img" aria-label={s.safetyQrLabel} dangerouslySetInnerHTML={{ __html: svg }} />
        </>
      )}
      {contact.verified ? (
        <p className="factor-notice" role="status">
          {s.safetyVerified}
        </p>
      ) : (
        <div className="factor-actions">
          {shown ? (
            <button type="button" className="btn btn-sm" onClick={() => void onVerified()}>
              {s.safetyMarkVerified}
            </button>
          ) : (
            <button type="button" className="btn btn-sm" onClick={() => setOpened(true)}>
              {s.safetyCompare}
            </button>
          )}
          {onLater && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onLater()}>
              {s.safetyLater}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
