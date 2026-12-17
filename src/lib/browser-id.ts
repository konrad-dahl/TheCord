import { createHash } from "node:crypto";

/**
 * The browser's own id, which is how the security log tells a sign-in from a browser the account has been seen in from one it
 * has not. The proxy gives a browser that carries a valid session a long-lived cookie with a random id the first time it sees
 * it (a visitor with no session gets none), and forwards the id to
 * the route on a request header it always sets itself (so a header a caller sends is never read). Only the SHA-256 of the id is
 * ever stored (hashBrowserId in lib/security-events.ts). The cookie is HttpOnly, Secure in production, SameSite=Lax and holds
 * nothing else; the privacy page says what it is for.
 */
export const BROWSER_COOKIE = "tc_browser";

/** The request header the proxy puts the browser's id on. The proxy sets it on every request itself, so a value a caller sends never gets through. */
export const BROWSER_HEADER = "x-tc-browser";

/** Four hundred days: the longest a browser keeps a cookie. */
export const BROWSER_COOKIE_MAX_AGE = 400 * 24 * 60 * 60;

/** The only thing kept of a browser's own id: a hash, so the log cannot be used to impersonate a browser. */
export function hashBrowserId(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

const SHAPE = /^[0-9a-f]{32}$/;

/** The id the request's cookie carries, or a new one. `fresh` says the cookie has to be set on the answer. */
export function browserIdFor(cookieValue: string | undefined): { id: string; fresh: boolean } {
  if (cookieValue && SHAPE.test(cookieValue)) return { id: cookieValue, fresh: false };
  return { id: crypto.randomUUID().replaceAll("-", ""), fresh: true };
}

/** Puts the id on the request headers the route will read, replacing whatever the caller sent under that name. */
export function withBrowserId(headers: Headers, id: string): Headers {
  headers.set(BROWSER_HEADER, id);
  return headers;
}
