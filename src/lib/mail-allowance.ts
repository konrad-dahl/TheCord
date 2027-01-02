import type { RateRule } from "./limits";
import type { SecurityAlertKind } from "./security-mail";
import { takeCallerRate, takeStoredRate } from "./stored-limits";

/**
 * How many security mails may go out (lib/security-mail.ts). The mail service gives one account 300 mails a day for
 * everything that is sent through it, so without a ceiling somebody who signs in over and over could use up the day for everybody else.
 * Two numbers, each in a fixed window of a day: one person's, and everybody's together. An event whose mail is held back is still in the
 * person's security log.
 *
 * A mail about a new browser may use only a part of each number. Signing in again costs nothing, and the rest is kept for the mails that
 * tell somebody their second step or their passkeys were changed.
 */
const DAY_MS = 24 * 60 * 60_000;
export const SECURITY_MAIL_RATE: RateRule = { max: 10, windowMs: DAY_MS };
export const SIGN_IN_MAIL_RATE: RateRule = { max: 7, windowMs: DAY_MS };
export const SECURITY_MAILS_IN_ALL: RateRule = { max: 100, windowMs: DAY_MS };
export const SIGN_IN_MAILS_IN_ALL: RateRule = { max: 70, windowMs: DAY_MS };

const MAIL = "security-mail";
const SIGN_IN = "security-mail-sign-in";
/** The key of everybody's row in CallerRateCounter, which belongs to no account: deleting one, or a restart, gives nothing back. */
const EVERYBODY = "everybody";

/**
 * Whether one more security mail may go to this person now ("yes"), or whose number is reached. A mail that may go is counted. When the
 * database cannot be asked the mail goes: a warning about a sign-in is not dropped on a guess.
 */
export async function mayMailSecurityAlert(personId: string, kinds: readonly SecurityAlertKind[], now: number = Date.now()): Promise<"yes" | "person" | "all"> {
  const signIn = kinds.every((kind) => kind === "SIGN_IN_NEW_BROWSER");
  try {
    if (signIn && !(await takeStoredRate(SIGN_IN, personId, SIGN_IN_MAIL_RATE, now)).ok) return "person";
    if (!(await takeStoredRate(MAIL, personId, SECURITY_MAIL_RATE, now)).ok) return "person";
    if (signIn && !(await takeCallerRate(SIGN_IN, EVERYBODY, SIGN_IN_MAILS_IN_ALL, now)).ok) return "all";
    if (!(await takeCallerRate(MAIL, EVERYBODY, SECURITY_MAILS_IN_ALL, now)).ok) return "all";
  } catch (error) {
    console.error("security mail allowance not read:", error instanceof Error ? error.message : "failed");
  }
  return "yes";
}
