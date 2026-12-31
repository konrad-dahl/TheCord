"use client";

import type { ReactNode } from "react";
import Avatar from "@/components/Avatar";
import { useI18n } from "@/i18n/I18nProvider";
import type { Applicant } from "@/lib/e2ee/people";

/**
 * One person an owner or a moderator decides about: the name, which is what the server says, and the short form of the identity
 * that the button lets in, which the person can read out from their own screen. With no identity there is nothing to let in yet, so
 * there is no button. `applicant` is null while the device looks.
 */
export default function ApplicantRow({ userId, name, avatarId, meta, applicant, busy, onLetIn, children }: { userId: string; name: string; avatarId: string | null; meta?: ReactNode; applicant: Applicant | null; busy: boolean; onLetIn: () => void; children?: ReactNode }) {
  const { t } = useI18n();
  const s = t.letIn;
  const about = applicant && applicant.kind !== "request" && applicant.kind !== "owner" ? (applicant.before ? s.kinds.before : s.kinds[applicant.kind]) : null;
  return (
    <li className="join-request" data-applicant={applicant?.userId}>
      <Avatar className="avatar avatar-sm" name={name} tintId={userId} pictureId={avatarId} />
      <div className="join-request-name">
        {name} {meta && <span className="blocked-meta">{meta}</span>}
        {applicant && (
          <p className="identity-line">
            {applicant.short ? (
              <>
                {s.identity} <code>{applicant.short}</code>
              </>
            ) : (
              s.noIdentity
            )}
          </p>
        )}
        {about && <p className="identity-line">{about}</p>}
        {applicant?.changed && (
          <p className="inline-error" role="alert">
            {s.changed}
          </p>
        )}
      </div>
      <div className="join-request-actions">
        {applicant?.short && (
          <button type="button" className="btn btn-sm" onClick={onLetIn} disabled={busy} aria-label={applicant.kind === "owner" ? s.confirmOwnerLabel(name, applicant.short) : s.letInLabel(name, applicant.short)}>
            {applicant.kind === "owner" ? s.confirmOwner : s.letIn}
          </button>
        )}
        {children}
      </div>
    </li>
  );
}
