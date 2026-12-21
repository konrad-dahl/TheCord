// Which origin a request came to, and which pages belong to which (docs/decisions/chat-origin.md). The chat client runs on
// its own origin, which loads no Clerk script; the rest of the site stays on the main origin. This file imports nothing
// that needs a server, because the proxy reads it.
import { langOf, matchRoute, routes, SITE, type RouteKey } from "@/site/routes";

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
const CHAT_KEYS: RouteKey[] = ["servers", "server", "serverSettings", "serverReports", "channel", "messages", "conversation"];

/** The first path segment of the chat client's pages, in each language. */
const CHAT_BASES = [routes.sv.servers, routes.sv.messages, routes.en.servers, routes.en.messages];

/** Whether a path is under the chat client's pages (the servers and the direct messages, in both languages), a real page or not. */
export function isChatPath(pathname: string): boolean {
  return CHAT_BASES.some((base) => pathname === base || pathname.startsWith(`${base}/`));
}

/**
 * Where on the chat origin's own tree a chat path is drawn: the page itself when the address is one of the chat client's
 * pages, else the chat frame's missing page with status 404, because the main origin's missing page holds Clerk.
 */
export function chatTarget(pathname: string): { path: string; status?: number } {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const lang = langOf(clean);
  const hit = matchRoute(lang, clean);
  if (hit && CHAT_KEYS.includes(hit.key)) return { path: `${CHAT_TREE}${clean}` };
  return { path: `${CHAT_TREE}${lang === "en" ? routes.en.home : ""}/missing`, status: 404 };
}

/** Where the chat origin's own pages live inside the app; src/proxy.ts rewrites to them, and an outside request for it is a 404. */
export const CHAT_TREE = "/chat-origin";

/** The paths that are not pages of the chat client and are still served on the chat origin. */
const SHARED_PREFIXES = ["/api/", "/_next/", "/.well-known/thecord/"];
const SHARED_FILES = ["/api", "/chat-sw.js", "/chat-start", "/chat-session", "/favicon.ico", "/icon.svg", "/apple-icon.png"];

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

/** The address on the main origin that signs the visitor in and hands the browser with this nonce hash a ticket for the chat origin. */
export function enterUrl(split: ChatSplit, path: string, nonceHash?: string): string {
  return `${split.main}/chat-enter?to=${encodeURIComponent(path)}${nonceHash ? `&n=${encodeURIComponent(nonceHash)}` : ""}`;
}

/** Whether a request came to the chat origin (by its host), with the split on. */
export function onChatOrigin(headers: Headers, env: Record<string, string | undefined> = process.env): boolean {
  const split = chatSplit(env);
  return split !== null && originOfRequest(headers, split) === "chat";
}
