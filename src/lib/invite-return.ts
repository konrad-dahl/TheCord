import { inviteCodeFrom } from "@/site/invite";

/**
 * An invite link across the sign-in. The secret of a link, and the key of its card, stand in the fragment of the address so that no
 * server gets them. The sign-in is Clerk's: it takes an address to come back to and may send it on, so it is given the page's address
 * without the fragment. The fragment waits here, in the storage of this tab, from the press on Sign in until the invite page takes it
 * back, and goes with the tab if nobody comes back.
 */

/** Moves the fragment out of the address and into the tab's storage. A browser that keeps nothing leaves the address as it is. */
export function keepInviteLink(): void {
  const { hash, pathname, search } = window.location;
  if (!inviteCodeFrom(hash.slice(1))) return;
  try {
    sessionStorage.setItem("invite-link", hash.slice(1));
    window.history.replaceState(window.history.state, "", pathname + search);
  } catch {
    // The person can open the link again once they are signed in
  }
}

/** Puts a kept link back in the address, unless the address has one of its own, and forgets it either way. */
export function restoreInviteLink(): void {
  try {
    const kept = sessionStorage.getItem("invite-link");
    if (kept === null) return;
    sessionStorage.removeItem("invite-link");
    const { hash, pathname, search } = window.location;
    // Clerk writes fragments of its own (#/sso-callback); only an invite's counts
    if (inviteCodeFrom(hash.slice(1))) return;
    window.history.replaceState(window.history.state, "", `${pathname}${search}#${kept}`);
    window.dispatchEvent(new Event("hashchange"));
  } catch {
    // Nothing was kept
  }
}
