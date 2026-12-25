import { createHash } from "node:crypto";
import { chatSplit, originOfRequest } from "./chat-origin";

/**
 * The browser's own id, which is how the security log tells a sign-in from a browser the account has been seen in from one it
 * has not. The proxy gives a browser that carries a valid session a long-lived cookie with a random id the first time it sees
 * it (a visitor with no session gets none), and forwards the id to
 * the route on a request header it always sets itself (so a header a caller sends is never read). Only the SHA-256 of the id is
 * ever stored (hashBrowserId in lib/security-events.ts). The cookie is HttpOnly, Secure in production, SameSite=Lax and holds
 * nothing else; the privacy page says what it is for. With the chat on its own address under the main one, the cookie is set
 * for the main host and every host below it (browserCookieDomain), so one browser has one id on both.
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

/** The values of the id cookie a Cookie header carries that have the shape of an id, in the order the browser sent them. */
export function browserIdsIn(cookieHeader: string | null | undefined): string[] {
  const found: string[] = [];
  for (const part of (cookieHeader ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at < 0 || part.slice(0, at).trim() !== BROWSER_COOKIE) continue;
    const value = part.slice(at + 1).trim();
    if (SHAPE.test(value)) found.push(value);
  }
  return found;
}

/**
 * The id a request's Cookie header stands for. A browser can send the cookie more than once, a host-only one from before the
 * cookie was set for both hosts next to the one for both, and the order they come in says nothing about which is which. The
 * smallest value wins, so the same two cookies give the same id on the main host and on the chat host, in any order, and the
 * cookie that is set on the answer then leaves one id. `fresh` is true only when the header holds none.
 */
export function browserIdFromHeader(cookieHeader: string | null | undefined): { id: string; fresh: boolean } {
  const ids = browserIdsIn(cookieHeader);
  if (ids.length === 0) return browserIdFor(undefined);
  return { id: ids.reduce((least, id) => (id < least ? id : least)), fresh: false };
}

/**
 * The Domain the id cookie is set with: the main host, when the chat origin is a host below it (thecord.konradsystems.se and
 * chat.thecord.konradsystems.se), so both hosts send the same cookie. It is never wider than the main host, and it is
 * undefined (the cookie stays host-only, as it always was) with the split off, with a chat host that is not below the main
 * host, on localhost or an address of numbers, and on a request made to neither of the two hosts.
 */
export function browserCookieDomain(headers: Headers, env: Record<string, string | undefined> = process.env): string | undefined {
  const split = chatSplit(env);
  if (!split || originOfRequest(headers, split) === null) return undefined;
  const main = new URL(split.main).hostname.toLowerCase();
  const chat = new URL(split.chat).hostname.toLowerCase();
  if (!main.includes(".") || main.endsWith(".localhost") || main.includes(":") || /^[0-9.]+$/.test(main)) return undefined;
  return chat.endsWith(`.${main}`) ? main : undefined;
}
