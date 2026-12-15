import type { Dict } from "@/i18n/dictionary";
import type { Reply } from "@/lib/second-factor-client";

/** The sentence for a refused call to /api/user/second-factor. */
export function factorMessage(t: Dict, reply: Extract<Reply, { ok: false }>): string {
  const s = t.secondFactor;
  switch (reply.error) {
    case "invalid_code":
      return s.invalidCode;
    case "locked": {
      const seconds = typeof reply.data.retryAfterSeconds === "number" ? reply.data.retryAfterSeconds : 900;
      return s.locked(Math.max(1, Math.ceil(seconds / 60)));
    }
    case "challenge_expired":
      return s.challengeExpired;
    case "passkey_refused":
    case "passkey_unknown":
      return s.passkeyRefused;
    case "too_many_passkeys":
      return s.passkeyTooMany(typeof reply.data.max === "number" ? reply.data.max : 10);
    case "passkey_exists":
      return s.passkeyExists;
    case "second_factor_unavailable":
      return s.unavailable;
    default:
      return s.failed;
  }
}
