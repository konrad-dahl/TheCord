// A production process with a missing Clerk secret or an empty AUTH_ALLOWED_ORIGINS stops here, at start,
// and not on the first sign-in.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateAuthConfig } = await import("@konrad-dahl/clerk-kit/next");
    validateAuthConfig();
    // The security log keeps 12 months: what is older is deleted now and once a day (retention is time, so a daily job is the right shape)
    const { startSecurityEventPurge } = await import("@/lib/security-events");
    startSecurityEventPurge();
  }
}
