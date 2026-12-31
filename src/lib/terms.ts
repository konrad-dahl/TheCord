/**
 * The version of the terms a person has to accept before they can use TheCord. It is the date the terms take effect, the
 * same date the legal texts show as "Applies from" on them. A material change to the terms or the privacy policy moves
 * it, and every account is asked to accept again. The privacy policy can carry a later date of its own, for a change that
 * asks nobody, and so can the accessibility statement, which nobody accepts: the tests name those dates.
 */
export const TERMS_VERSION = "2026-12-29";

/** The age the terms set as the minimum (D-0396). The person confirms it when they accept. */
export const MINIMUM_AGE = 13;

/** True when the person has accepted the current version of the terms. A null version (never accepted) is false. */
export function hasAcceptedTerms(user: { termsVersion: string | null }): boolean {
  return user.termsVersion === TERMS_VERSION;
}
