/**
 * The person who runs the site. They read the reports that no server's moderators can: those about a direct message and
 * those about a person outside any server. Who they are is set in the environment, SITE_OWNER_CLERK_IDS (one Clerk user id,
 * or several separated by commas), and compared with the Clerk user id of the signed-in account. An email address names
 * nobody for good: Clerk can hand a freed address to another person, who would then read what only the site's owner reads,
 * so no address is compared. The account is the one session-sync.ts has read from Clerk, which requires a verified primary
 * email, and a row flagged orphaned is nobody's. With the variable unset nobody is the site's owner and those reports wait
 * unread (the interface says so to the reporter only as "sent"). The id is never sent to a browser.
 */
export function isSiteOwner(
  user: { clerkId: string; orphanedAt?: Date | null } | null | undefined,
  env: string | undefined = process.env.SITE_OWNER_CLERK_IDS,
): boolean {
  if (!user || !env || user.orphanedAt) return false;
  const clerkId = user.clerkId.trim();
  return clerkId !== "" && env.split(",").some((entry) => entry.trim() === clerkId);
}
