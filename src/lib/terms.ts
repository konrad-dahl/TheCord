/**
 * The version of the terms a person has to accept before they can use TheCord. It is the date the terms take effect, the
 * same date the dictionary shows as "Applies from" on them. A material change to the terms or the privacy policy moves
 * it, and every account is asked to accept again. The privacy policy can carry a later date of its own, for a change that
 * asks nobody, and so can the accessibility statement, which nobody accepts: the tests name those dates.
 */
export const TERMS_VERSION = "2026-12-17";

/**
 * The version of the terms and the privacy policy that describe the encrypted service (src/i18n/legal-e2ee.ts). They are what a
 * page shows, and what a person is asked to accept, from the day `E2EE_ENABLED=true`: until then TERMS_VERSION stands and nobody
 * is asked again. When the switch is turned on, every account is asked once more, since the texts changed materially.
 */
export const E2EE_TERMS_VERSION = "2026-12-29";

/** The version in force on this server: the encrypted service's once the switch is on, otherwise TERMS_VERSION. Server only. */
export function currentTermsVersion(env: Record<string, string | undefined> = process.env): string {
  // The switch's own rule (src/lib/e2ee-server/flag.ts): on only when the value is the text `true`
  return env.E2EE_ENABLED === "true" ? E2EE_TERMS_VERSION : TERMS_VERSION;
}

/** The age the terms set as the minimum (D-0396). The person confirms it when they accept. */
export const MINIMUM_AGE = 13;

/** True when the person has accepted the current version of the terms. A null version (never accepted) is false. */
export function hasAcceptedTerms(user: { termsVersion: string | null }): boolean {
  return user.termsVersion === currentTermsVersion();
}
