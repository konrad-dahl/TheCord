// Where Clerk's provider is mounted (src/site/AppShell.tsx). A visitor who only reads the public pages (the start page, the
// policy, the terms, the guidelines, the report, notice and accessibility pages and the 404) gets no Clerk script and no
// Clerk cookie from TheCord's pages. Clerk is mounted for a request that carries a session, and for the two pages where a
// person with no session signs in: the sign-in page, and the invite page, whose card offers the sign-in in place because
// the secret in the address fragment never leaves the browser.
import { langOf, matchRoute, type RouteKey } from "./routes";

const SIGN_IN_PAGES: RouteKey[] = ["signIn", "invite"];

/** True for the pages that mount Clerk for a person with no session: the sign-in page and the invite page, in both languages. */
export function isSignInPage(path: string): boolean {
  const hit = matchRoute(langOf(path), path);
  return hit !== null && SIGN_IN_PAGES.includes(hit.key);
}

/** Whether the page frame mounts Clerk: a session was read from the request, or the page is one that signs a person in. */
export function mountsClerk({ hasSession, path }: { hasSession: boolean; path: string }): boolean {
  return hasSession || isSignInPage(path);
}
