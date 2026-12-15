/**
 * The person who runs the site. They read the reports that no server's moderators can: those about a direct message and
 * those about a person outside any server. Who they are is set in the environment, SITE_OWNER_EMAILS (one address, or
 * several separated by commas), and compared with the address of the signed-in account without regard to case. With the
 * variable unset nobody is the site's owner and those reports wait unread (the interface says so to the reporter only as
 * "sent"). The address is never sent to a browser.
 */
export function isSiteOwner(user: { email: string } | null | undefined, env: string | undefined = process.env.SITE_OWNER_EMAILS): boolean {
  if (!user || !env) return false;
  const email = user.email.trim().toLowerCase();
  return email !== "" && env.split(",").some((entry) => entry.trim().toLowerCase() === email);
}
