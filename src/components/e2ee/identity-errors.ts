import type { Dict } from "@/i18n/dictionary";

/** The sentence for what the identity layer refused with. An error from the worker carries a name, a message and maybe a status. */
export function identityMessage(t: Dict, error: unknown, fallback: string): string {
  const e = error as { name?: string; message?: string; status?: number } | null;
  const s = t.e2ee;
  switch (e?.name) {
    case "RecoveryError":
      return /typing mistake/.test(e.message ?? "") ? s.restoreTypo : s.restoreMalformed;
    case "RestoreMismatchError":
      return s.restoreMismatch;
    case "EnrolmentError":
      return s.approveNoMatch;
    case "EnrolmentAnswerError":
      return s.enrolNotAnswered;
    case "EnrolmentExpiredError":
      return s.approveExpired;
    case "IdentityReplacedError":
      return s.identityReplaced;
    case "PasskeyWithoutPrf":
      return s.restoreNoPrf;
    default:
  }
  // The day's registrations of devices are used up (TOO_MANY_TIMES), which is not the lock of the recovery
  if (e?.status === 429 && /too many times/.test(e.message ?? "")) return s.devicesTooMany;
  if (e?.status === 429) return s.restoreLocked;
  if (e?.status === 403 && /invalid_proof/.test(e.message ?? "")) return s.restoreWrong;
  return fallback;
}
