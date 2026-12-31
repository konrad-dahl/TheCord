// How a signed-in person crosses to the chat origin without Clerk (docs/decisions/chat-origin.md). The chat origin loads no
// Clerk script and runs no Clerk handshake, so it has a session of its own: a signed, HTTP-only cookie that names the person and
// the Clerk session they signed in with. It is given in exchange for a ticket, which the main origin makes for a person whose
// Clerk session it has just checked. The ticket lives one minute, works once and is tied to the browser that asked for it.
// Every request on the chat origin then checks, through Clerk's Backend API, that the Clerk session is still active. TheCord's
// own second factor crosses with the ticket as well: the ticket carries the person's id and the time their factor was last
// shown on the main origin, and the chat origin writes its own proof cookie from them (src/app/chat-session/route.ts).
import { createHash, randomBytes } from "node:crypto";
import { clerkApi, type ClerkSessionAnswer } from "./clerk-api";
import { mac, verifyMac } from "./second-factor/crypto";

/** The chat origin's session cookie. The name is written out where it is set, because src/site/storage.ts lists every cookie by its literal name. */
export const CHAT_SESSION_COOKIE = "thecord_chat";
/** The cookie that ties a ticket to the browser that asked for it. */
export const CHAT_ENTER_COOKIE = "thecord_enter";

export const TICKET_TTL_MS = 60 * 1000;
/** An hour: somebody new signs in, installs an authenticator app and sets it up between the start of the way in and its end. */
export const ENTER_TTL_MS = 60 * 60 * 1000;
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
  /** The app's id for the person (`User.id`), which the proof of the second factor is bound to. */
  userId: string;
  /** When the person last showed a second factor on the main origin (the proof's `verifiedAt`); the ten-minute rule reads it on the chat origin too. */
  verifiedAt: number;
  /** The hash of the nonce in the browser's thecord_enter cookie. */
  nonceHash: string;
  /** The chat path to land on. */
  to: string;
}

/**
 * What each signed value is: the number its first field carries and how many fields it holds. A value of an earlier shape (a
 * ticket made before the second factor crossed, which has seven fields) is refused here, whatever its signature says.
 */
const SHAPES = {
  "chat-ticket": { version: 2, fields: 9 },
  "chat-session": { version: 2, fields: 5 },
} as const;

function seal(purpose: keyof typeof SHAPES, fields: unknown[]): string {
  const body = Buffer.from(JSON.stringify([SHAPES[purpose].version, ...fields])).toString("base64url");
  return `${body}.${mac(purpose, body)}`;
}

function open(purpose: keyof typeof SHAPES, value: string): unknown[] | null {
  const [body, signature, extra] = value.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!verifyMac(purpose, body, signature)) return null;
  try {
    const fields = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    const shape = SHAPES[purpose];
    return Array.isArray(fields) && fields[0] === shape.version && fields.length === shape.fields ? fields : null;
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
  return seal("chat-ticket", [
    ticket.clerkId,
    ticket.userId,
    ticket.sessionId,
    ticket.verifiedAt,
    ticket.nonceHash,
    ticket.to,
    now + TICKET_TTL_MS,
    randomBytes(12).toString("base64url"),
  ]);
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
  const [, clerkId, userId, sessionId, verifiedAt, nonceHash, to, until, id] = fields;
  if (!isText(clerkId) || !isText(userId) || !isText(sessionId) || !isText(nonceHash) || !isText(to) || !isText(id)) return null;
  if (typeof until !== "number" || typeof verifiedAt !== "number" || !Number.isFinite(verifiedAt)) return null;
  if (now >= until || until > now + TICKET_TTL_MS + 1000) return null;
  for (const [key, expires] of spent) if (expires <= now) spent.delete(key);
  if (spent.has(id) || spent.size >= MAX_REMEMBERED) return null;
  spent.set(id, until);
  return { clerkId, userId, sessionId, verifiedAt, nonceHash, to };
}

/** The value of the chat cookie for this person. */
export function signChatSession(identity: ChatIdentity, now = Date.now()): string {
  return seal("chat-session", [identity.clerkId, identity.sessionId, now + CHAT_SESSION_MS, now]);
}

function readChatFields(headers: Headers, now: number): (ChatIdentity & { issuedAt: number }) | null {
  const raw = cookieFrom(headers, CHAT_SESSION_COOKIE);
  if (!raw) return null;
  try {
    const fields = open("chat-session", raw);
    if (!fields) return null;
    const [, clerkId, sessionId, until, issuedAt] = fields;
    if (!isText(clerkId) || !isText(sessionId) || typeof until !== "number" || typeof issuedAt !== "number" || now >= until) return null;
    return { clerkId, sessionId, issuedAt };
  } catch {
    // No application key: nothing can be checked, so nobody is signed in
    return null;
  }
}

/** Who the chat cookie of a request names, when its signature holds and it has not run out; Clerk is not asked. */
export function readChatCookie(headers: Headers, now = Date.now()): ChatIdentity | null {
  const read = readChatFields(headers, now);
  return read ? { clerkId: read.clerkId, sessionId: read.sessionId } : null;
}

/** How long after the chat cookie was given a way in that has just run still counts as just run (see `wayInJustRan`). */
export const WAY_IN_RECENT_MS = 60 * 1000;

/**
 * Whether the chat cookie of this request was given less than a minute ago, which is to say the way in (/chat-start,
 * /chat-enter, /chat-session) has just run. A page whose second-factor step is not "ok" right after it does not send the person
 * round the way in a second time: that would be a loop, so it shows the check on the chat origin itself.
 */
export function wayInJustRan(headers: Headers, now = Date.now()): boolean {
  const read = readChatFields(headers, now);
  return read !== null && now - read.issuedAt < WAY_IN_RECENT_MS;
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

/** Records that a session has ended when Clerk has said so elsewhere (the stream guard), ahead of a remembered "active". */
export function markSessionEnded(sessionId: string, now = Date.now()): void {
  remember(sessionId, false, now);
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
