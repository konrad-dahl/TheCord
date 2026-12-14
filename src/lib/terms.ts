/**
 * The version of the terms a person has to accept before they can use TheCord. It is the date the terms (and the
 * privacy policy beside them) take effect, the same date the dictionary shows as "Applies from". A material change
 * to either text moves both together: a test fails when they differ, and every account is asked to accept again.
 */
export const TERMS_VERSION = "2026-12-14";

/** The age the terms set as the minimum (D-0396). The person confirms it when they accept. */
export const MINIMUM_AGE = 13;

/** True when the person has accepted the current version of the terms. A null version (never accepted) is false. */
export function hasAcceptedTerms(user: { termsVersion: string | null }): boolean {
  return user.termsVersion === TERMS_VERSION;
}
