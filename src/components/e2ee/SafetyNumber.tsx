"use client";

import { useMemo } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import type { ContactStatus } from "@/lib/e2ee/engine";
import { qrSvg } from "@/lib/second-factor/qr";

/** The safety number with a person: sixty digits in groups of five, the code to scan, and the button that says the numbers matched. */
export default function SafetyNumber({ name, contact, onVerified }: { name: string; contact: ContactStatus; onVerified: () => Promise<void> }) {
  const { t } = useI18n();
  const s = t.e2ee;
  // The picture is made here from numbers and path commands only (src/lib/second-factor/qr.ts)
  const svg = useMemo(() => qrSvg(contact.qr), [contact.qr]);
  return (
    <section className="factor-block e2ee-safety" aria-label={s.safetyTitle(name)}>
      <h3 className="settings-subheading">{s.safetyTitle(name)}</h3>
      <p className="settings-lead">{s.safetyLead}</p>
      <p className="e2ee-digits">
        <code>{contact.safetyNumber}</code>
      </p>
      <div className="factor-qr" role="img" aria-label={s.safetyQrLabel} dangerouslySetInnerHTML={{ __html: svg }} />
      {contact.verified ? (
        <p className="factor-notice" role="status">
          {s.safetyVerified}
        </p>
      ) : (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onVerified()}>
          {s.safetyMarkVerified}
        </button>
      )}
    </section>
  );
}
