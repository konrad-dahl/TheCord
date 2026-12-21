// Which origin a request came to, and which pages belong to which (docs/decisions/chat-origin.md). The chat client runs on
// its own origin, which loads no Clerk script; the rest of the site stays on the main origin. This file imports nothing
// that needs a server, because the proxy reads it.
import { langOf, matchRoute, pathTo, routes, SITE, type RouteKey } from "@/site/routes";

/** The request header the proxy sets on a request that came to the chat origin. A value a client sends is always replaced. */
export const CHAT_HEADER = "x-chat-origin";

/** The two origins, when the split is on. */
export interface ChatSplit {
  /** The chat origin, from CHAT_ORIGIN: scheme and host, no trailing slash. */
  chat: string;
  /** The main origin: where sign-in, settings and the public pages are. */
  main: string;
}

function originOf(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    return /^https?:$/.test(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * The split is on when the end-to-end encryption switch is on and CHAT_ORIGIN is an address; otherwise null, and nothing
 * is redirected, no page changes and no worker is registered. The main origin is MAIN_ORIGIN, or the site's address.
 */
export function chatSplit(env: Record<string, string | undefined> = process.env): ChatSplit | null {
  if (env.E2EE_ENABLED !== "true") return null;
  const chat = originOf(env.CHAT_ORIGIN);
  if (!chat) return null;
  const main = originOf(env.MAIN_ORIGIN) ?? SITE;
  return main === chat ? null : { chat, main };
}

/** Throws when the split is on and AUTH_ALLOWED_ORIGINS does not list the chat origin: its tokens and its writes would be refused. */
export function validateChatOrigin(env: Record<string, string | undefined> = process.env): void {
  if (env.E2EE_ENABLED === "true" && env.CHAT_ORIGIN?.trim() && !originOf(env.CHAT_ORIGIN)) {
    throw new Error("CHAT_ORIGIN is not an address (https://chat.example.com)");
  }
  const split = chatSplit(env);
  if (!split) return;
  const allowed = (env.AUTH_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, "").toLowerCase());
  if (!allowed.includes(split.chat.toLowerCase())) {
    throw new Error(`AUTH_ALLOWED_ORIGINS must list the chat origin ${split.chat}`);
  }
}

/** Which of the two origins a request was made to: by its Host (or the one the edge forwarded), else neither. */
export function originOfRequest(headers: Headers, split: ChatSplit): "chat" | "main" | null {
  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
  if (!host) return null;
  if (host === new URL(split.chat).host.toLowerCase()) return "chat";
  if (host === new URL(split.main).host.toLowerCase()) return "main";
  return null;
}

/** The pages of the chat client: the servers (and what is under one) and the direct messages, in both languages. */
export const CHAT_KEYS: RouteKey[] = ["servers", "server", "serverSettings", "serverReports", "channel", "messages", "conversation"];

/** The first path segment of the chat client's pages, in each language. */
const CHAT_BASES = [routes.sv.servers, routes.sv.messages, routes.en.servers, routes.en.messages];

/** Whether a path is under the chat client's pages (the servers and the direct messages, in both languages), a real page or not. */
export function isChatPath(pathname: string): boolean {
  return CHAT_BASES.some((base) => pathname === base || pathname.startsWith(`${base}/`));
}

/** The one fixed HTML file the chat origin answers every chat address with (written by scripts/build-chat-client.mjs). */
export const CHAT_SHELL = "/chat-shell.html";

/**
 * What the chat origin answers a chat path with: the fixed shell for every address, with status 404 for an address that is
 * none of the chat client's pages. The bytes are the same either way (the client draws its own missing page), and the main
 * origin's missing page is never used because it holds Clerk.
 */
export function chatTarget(pathname: string): { path: string; status?: number } {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const hit = matchRoute(langOf(clean), clean);
  if (hit && CHAT_KEYS.includes(hit.key)) return { path: CHAT_SHELL };
  return { path: CHAT_SHELL, status: 404 };
}

/** The paths that are not pages of the chat client and are still served on the chat origin. */
const SHARED_PREFIXES = ["/api/", "/_next/", "/.well-known/thecord/", "/chat-app/"];
const SHARED_FILES = ["/api", "/chat-sw.js", "/chat-shell.html", "/chat-start", "/chat-session", "/favicon.ico", "/icon.svg", "/apple-icon.png"];

/** Whether the chat origin serves the path itself; anything else is sent to the main origin. */
export function chatServes(pathname: string): boolean {
  return isChatPath(pathname) || SHARED_FILES.includes(pathname) || SHARED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** A path to go to on the chat origin after sign-in: a chat page, written as a path and never as an address. */
export function safeChatTarget(value: string | null | undefined, fallback: string = routes.sv.servers): string {
  // One slash at the start and no second, no backslash, no control character: a path on this origin and nothing an address could be
  if (!value || !/^\/(?![/\\])/.test(value) || /[\u0000-\u001f]/.test(value)) return fallback;
  let pathname: string;
  try {
    pathname = new URL(value, "https://x.invalid").pathname;
  } catch {
    return fallback;
  }
  return isChatPath(pathname) ? value : fallback;
}

/**
 * The address on the chat origin that starts the way in for a visitor with no session: it gives the browser a nonce and sends it
 * to the main origin (`enterUrl`), which signs the visitor in if need be and sends back a ticket for this browser alone.
 */
export function startUrl(split: ChatSplit, path: string): string {
  return `${split.chat}/chat-start?to=${encodeURIComponent(path)}`;
}

/** The path and query of /chat-enter, which the main origin answers; `enterUrl` puts the main origin in front of it. */
export function enterPath(path: string, nonceHash?: string): string {
  return `/chat-enter?to=${encodeURIComponent(path)}${nonceHash ? `&n=${encodeURIComponent(nonceHash)}` : ""}`;
}

/** The address on the main origin that signs the visitor in and hands the browser with this nonce hash a ticket for the chat origin. */
export function enterUrl(split: ChatSplit, path: string, nonceHash?: string): string {
  return `${split.main}${enterPath(path, nonceHash)}`;
}

/** The query parameter of the main origin's second-factor screen that names where to go once the person has shown a factor. */
export const ENTER_RETURN_PARAM = "enter";

/**
 * Where /chat-enter sends a person whose second factor is not "ok": the page of the main origin that shows the set-up or the
 * check in place of itself (the settings page; `secondFactorBarrier` is the same screen every page uses), with the way back to
 * /chat-enter. The screen reads the way back from the address when the factor is shown (`enterReturn`).
 */
export function secondFactorUrl(split: ChatSplit, path: string, nonceHash: string): string {
  return `${split.main}${pathTo(langOf(path), "settings")}?${ENTER_RETURN_PARAM}=${encodeURIComponent(enterPath(path, nonceHash))}`;
}

/**
 * The way back the second-factor screen may follow, read from the address's query: a path of /chat-enter on this origin and
 * nothing else (one slash and no second, no address, no backslash), so the parameter cannot be made to lead anywhere else.
 */
export function enterReturn(search: string): string | null {
  const value = new URLSearchParams(search).get(ENTER_RETURN_PARAM);
  return value !== null && /^\/chat-enter\?[A-Za-z0-9%._~&=!*'()-]*$/.test(value) ? value : null;
}

/** Where a page of the chat origin whose second-factor step is not "ok" sends the person: the start of the way in, back to this same page, so the proof is renewed through the main origin. */
export function wayInUrl(split: ChatSplit, path: string | null): string {
  return startUrl(split, safeChatTarget(path));
}

/** Whether a request came to the chat origin (by its host), with the split on. */
export function onChatOrigin(headers: Headers, env: Record<string, string | undefined> = process.env): boolean {
  const split = chatSplit(env);
  return split !== null && originOfRequest(headers, split) === "chat";
}
