// A production process with a missing Clerk secret or an empty AUTH_ALLOWED_ORIGINS stops here, at start,
// and not on the first sign-in.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateAuthConfig } = await import("@konrad-dahl/clerk-kit/next");
    validateAuthConfig();
    // The chat origin's tokens and writes are refused unless AUTH_ALLOWED_ORIGINS lists it (docs/decisions/chat-origin.md)
    const { validateChatOrigin } = await import("@/lib/chat-origin");
    validateChatOrigin();
    // The chat client's files against the signed build: at start and every minute (docs/build-verification.md, "The server's own stop")
    const { startBuildStop } = await import("@/lib/build-stop");
    startBuildStop();
    // The newsletter form's rate counter keys its hash of the caller's address with a server secret that production must have
    const { validateCallerKey } = await import("@/lib/beta");
    validateCallerKey();
    // The security log keeps 12 months: what is older is deleted now and once a day (retention is time, so a daily job is the right shape), and so is the ended suspension of a deleted account
    const { startSecurityEventPurge } = await import("@/lib/security-events");
    startSecurityEventPurge();
    // Addresses that are not sealed yet, or sealed under the key before this one, are sealed some minutes from now and once a day
    const { startAddressSealing } = await import("@/lib/address-sealing");
    startAddressSealing();
    // The evidence of a report of an encrypted message is kept 90 days and then deleted, now and once a day
    const { startReportEvidencePurge } = await import("@/lib/reports");
    startReportEvidencePurge();
    // Encrypted commits and messages that every device has passed are deleted once they are 30 days old, now and once a day
    const { startEncryptedPrune } = await import("@/lib/e2ee-server/prune");
    startEncryptedPrune();
    // Calls from before calls were encrypted end when the version that encrypts them starts
    const { startUnencryptedCallsEnd } = await import("@/lib/voice-db");
    startUnencryptedCallsEnd();
    // Somebody the media server no longer has in their call goes off its list, also when nothing said that they left
    const { startVoiceWatch } = await import("@/lib/voice-watch");
    startVoiceWatch();
    // The streams and the call of somebody whose account is suspended end within half a minute
    const { startSuspensionWatch } = await import("@/lib/suspension-watch");
    startSuspensionWatch();
  }
}
