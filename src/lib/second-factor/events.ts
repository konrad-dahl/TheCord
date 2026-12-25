import type { SecurityEventKind } from "@prisma/client";
import { browserLabel, recordSecurityEvent } from "../security-events";
import { requestPlace, type RequestOrigin } from "../security-mail";

/**
 * What a change to TheCord's own second step writes to the security log. The routes under /api/user/second-factor call
 * `recordFactorChange` once, after the change has been made and not before, so a request that was refused or whose change
 * failed writes nothing; the store calls it for the two things that happen inside a code check (a backup code spent, the
 * lock). One call is one mail: a change that writes two lines (the authenticator app is turned on and its backup codes are
 * made) is told in one, and the lines of a person's first set-up that fall in one window are told in one too
 * (lib/security-mail.ts).
 */

/** The device (the browser's name from its User-Agent) and the place (Cloudflare's headers) of a request, as the log and the mail name them. */
export function requestOrigin(headers: Pick<Headers, "get">): RequestOrigin {
  return { device: browserLabel(headers.get("user-agent")), place: requestPlace(headers) };
}

export interface FactorChange {
  /** Where the request came from; nothing is named when a code check ran without one. */
  origin?: RequestOrigin;
  /** A short plain line for the log (a passkey's name); never a code. */
  detail?: string | null;
  /** The person had no second step before this change, so it is the first set-up. */
  setup?: boolean;
}

export async function recordFactorChange(userId: string, kinds: SecurityEventKind | readonly SecurityEventKind[], change: FactorChange = {}): Promise<void> {
  await recordSecurityEvent(userId, kinds, { detail: change.detail ?? null, device: change.origin?.device ?? null, place: change.origin?.place ?? null, setup: change.setup });
}
