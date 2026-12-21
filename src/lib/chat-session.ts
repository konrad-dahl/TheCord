// How a signed-in person crosses to the chat origin without Clerk (docs/decisions/chat-origin.md). The chat origin loads no
// Clerk script and runs no Clerk handshake, so it has a session of its own: a signed, HTTP-only cookie that names the person and
// the Clerk session they signed in with. It is given in exchange for a ticket, which the main origin makes for a person whose
// Clerk session it has just checked. The ticket lives one minute, works once and is tied to the browser that asked for it.
// Every request on the chat origin then checks, through Clerk's Backend API, that the Clerk session is still active.
import { createHash, randomBytes } from "node:crypto";
import { clerkApi, type ClerkSessionAnswer } from "./clerk-api";
import { mac, safeEqual } from "./second-factor/crypto";

/** The chat origin's session cookie. The name is written out where it is set, because src/site/storage.ts lists every cookie by its literal name. */
export const CHAT_SESSION_COOKIE = "thecord_chat";
/** The cookie that ties a ticket to the browser that asked for it. */
export const CHAT_ENTER_COOKIE = "thecord_enter";

export const TICKET_TTL_MS = 60 * 1000;
export const ENTER_TTL_MS = 10 * 60 * 1000;
/** How long the chat cookie works at most. Clerk's own session ending ends it sooner (see `sessionLive`). */
export const CHAT_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
/** An answer of Clerk that the session is active is used for this long before Clerk is asked again. */
export const LIVE_FOR_MS = 60 * 1000;
/** When Clerk cannot be reached, a session that was active this recently still counts as active. */
export const LIVE_GRACE_MS = 10 * 60 * 1000;

const MAX_REMEMBERED = 5000;

/** What a ticket and a chat cookie say of the person. */
export interface ChatIdentity {
  /** The Clerk user id. */
  clerkId: string;
  /** The Clerk session id the person signed in with on the main origin. */
  sessionId: string;
}

export interface Ticket extends ChatIdentity {
  /** The hash of the nonce in the browser's thecord_enter cookie. */
  nonceHash: string;
  /** The chat path to land on. */
  to: string;
}

function seal(purpose: "chat-ticket" | "chat-session", fields: unknown[]): string {
  const body = Buffer.from(JSON.stringify(fields)).toString("base64url");
  return `${body}.${mac(purpose, body)}`;
}

function open(purpose: "chat-ticket" | "chat-session", value: string): unknown[] | null {
  const [body, signature, extra] = value.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, mac(purpose, body))) return null;
  try {
    const fields = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return Array.isArray(fields) && fields[0] === 1 ? fields : null;
  } catch {
    return null;
  }
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length < 2048;

export function cookieFrom(headers: Headers, name: string): string | null {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** A new nonce for a browser that starts the way in, and the hash that goes to the main origin in its place. */
export function newEnterNonce(): { nonce: string; hash: string } {
  const nonce = randomBytes(24).toString("base64url");
  return { nonce, hash: hashNonce(nonce) };
}

export function hashNonce(nonce: string): string {
  return createHash("sha256").update(nonce).digest("base64url");
}

/** What a hash made by `hashNonce` looks like: the main origin takes no other value from the address. */
export const isNonceHash = (value: string | null | undefined): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

/** Makes the ticket for a person whose Clerk session the caller has just checked. */
export function mintTicket(ticket: Ticket, now = Date.now()): string {
  return seal("chat-ticket", [1, ticket.clerkId, ticket.sessionId, ticket.nonceHash, ticket.to, now + TICKET_TTL_MS, randomBytes(12).toString("base64url")]);
}

// A ticket works once. The chat origin and the main origin are one process, so the tickets spent are kept in its memory until
// they would have run out anyway; a restart inside that minute forgets them, and a ticket that was spent then is also tied to the
// browser that asked for it, which it has already been used by.
const globalForTickets = globalThis as unknown as { thecordSpentTickets?: Map<string, number> };
const spent: Map<string, number> = (globalForTickets.thecordSpentTickets ??= new Map());

export function resetSpentTickets(): void {
  spent.clear();
}

/** The ticket's content when the signature holds, it has not run out and nobody has used it; the call uses it up. */
export function redeemTicket(value: string, now = Date.now()): Ticket | null {
  const fields = open("chat-ticket", value);
  if (!fields) return null;
  const [, clerkId, sessionId, nonceHash, to, until, id] = fields;
  if (!isText(clerkId) || !isText(sessionId) || !isText(nonceHash) || !isText(to) || !isText(id) || typeof until !== "number") return null;
  if (now >= until || until > now + TICKET_TTL_MS + 1000) return null;
  for (const [key, expires] of spent) if (expires <= now) spent.delete(key);
  if (spent.has(id) || spent.size >= MAX_REMEMBERED) return null;
  spent.set(id, until);
  return { clerkId, sessionId, nonceHash, to };
}

/** The value of the chat cookie for this person. */
export function signChatSession(identity: ChatIdentity, now = Date.now()): string {
  return seal("chat-session", [1, identity.clerkId, identity.sessionId, now + CHAT_SESSION_MS]);
}

/** Who the chat cookie of a request names, when its signature holds and it has not run out; Clerk is not asked. */
export function readChatCookie(headers: Headers, now = Date.now()): ChatIdentity | null {
  const raw = cookieFrom(headers, CHAT_SESSION_COOKIE);
  if (!raw) return null;
  try {
    const fields = open("chat-session", raw);
    if (!fields) return null;
    const [, clerkId, sessionId, until] = fields;
    if (!isText(clerkId) || !isText(sessionId) || typeof until !== "number" || now >= until) return null;
    return { clerkId, sessionId };
  } catch {
    // No application key: nothing can be checked, so nobody is signed in
    return null;
  }
}

interface Verdict {
  active: boolean;
  at: number;
}
const globalForLive = globalThis as unknown as { thecordLiveSessions?: Map<string, Verdict> };
const known: Map<string, Verdict> = (globalForLive.thecordLiveSessions ??= new Map());

export function resetLiveSessions(): void {
  known.clear();
}

function remember(sessionId: string, active: boolean, now: number): void {
  if (known.size >= MAX_REMEMBERED) for (const [key, verdict] of known) if (now - verdict.at > LIVE_GRACE_MS) known.delete(key);
  if (known.size >= MAX_REMEMBERED) known.clear();
  known.set(sessionId, { active, at: now });
}

/**
 * Asks Clerk's Backend API whether the session is still active, and remembers the answer for a minute (an ended session is
 * remembered for good: Clerk does not bring one back). `unavailable` is Clerk not answering, which is not an answer.
 */
export async function sessionLive(sessionId: string, now = Date.now()): Promise<ClerkSessionAnswer["status"]> {
  const before = known.get(sessionId);
  if (before && !before.active) return "ended";
  if (before && now - before.at < LIVE_FOR_MS) return "active";
  const answer = await clerkApi().getSession(sessionId);
  if (answer.status === "active") remember(sessionId, true, now);
  else if (answer.status === "ended") remember(sessionId, false, now);
  return answer.status;
}

/**
 * The person a request on the chat origin is: the chat cookie, with the Clerk session behind it checked through Clerk. A
 * session Clerk says has ended is nobody. When Clerk does not answer, a session seen active in the last ten minutes goes on and
 * any other is nobody (a request never passes on a silence it has not seen an answer before).
 */
export async function chatSessionOf(headers: Headers, now = Date.now()): Promise<ChatIdentity | null> {
  const identity = readChatCookie(headers, now);
  if (!identity) return null;
  const live = await sessionLive(identity.sessionId, now);
  if (live === "active") return identity;
  if (live === "unavailable") {
    const before = known.get(identity.sessionId);
    if (before?.active && now - before.at < LIVE_GRACE_MS) return identity;
  }
  return null;
}
