import { NextResponse } from "next/server";

/**
 * How fast and how much one person may send and create. Every number is here, and nowhere else; docs/engineering.md lists them.
 *
 * The app runs as one container (see docs/engineering.md), so the counts of the rules below that are about speed are kept in this
 * process, like the bus and the typing limit: nothing is stored, and a restart forgets them. A rule is `max` calls in any
 * `windowMs`. The four rules under "Counted in the database" are the ones a person could use to harm others or the
 * server's disk over hours, so their counts are rows (src/lib/stored-limits.ts) and a restart does not reset them.
 */
export interface RateRule {
  max: number;
  windowMs: number;
}

/**
 * What a device sends to an encrypted group: a message, an edit, a delete, a reaction or a read marker, and what it sends by itself when a
 * server or a channel is made (the names, their key, its build). The server cannot tell these apart, so there is room for both.
 */
export const MESSAGE_RATE: RateRule = { max: 30, windowMs: 10_000 };
/** Looks at an invite before joining (the invite card): a person guessing tokens meets this long before one is found. */
export const PREVIEW_RATE: RateRule = { max: 30, windowMs: 60_000 };
/** Uploaded files, in a channel or a conversation. */
export const UPLOAD_RATE: RateRule = { max: 10, windowMs: 60_000 };

// Counted in the database (takeStoredRate in src/lib/stored-limits.ts): each is `max` calls in a fixed window of `windowMs`.

/** New conversations one person opens (reopening one they already have is not counted). */
export const CONVERSATION_RATE: RateRule = { max: 20, windowMs: 60 * 60_000 };
/** Profile pictures one person uploads, each up to 2 MB. */
export const AVATAR_RATE: RateRule = { max: 10, windowMs: 60 * 60_000 };
/** Exports of the person's data, each a full read of everything they wrote. */
export const EXPORT_RATE: RateRule = { max: 5, windowMs: 60 * 60_000 };
/** Presses of an invite's join button, a code that is wrong or a server already joined included. */
export const JOIN_RATE: RateRule = { max: 10, windowMs: 10 * 60_000 };
/**
 * What an owner or a moderator does that leaves a line in the server's log for good: a new invite, a time-out and its end, a role, a ban lifted,
 * the ownership handed over, the encryption restarted. All together. Removing and banning somebody are never held back.
 */
export const MODERATION_RATE: RateRule = { max: 120, windowMs: 60 * 60_000 };

/** Open live streams of one person to one server; one more closes the person's oldest one to that server. */
export const MAX_STREAMS_PER_SERVER = 5;
/** Open live streams of one person in all; one more closes the person's oldest one. */
export const MAX_STREAMS_TOTAL = 20;

/** Servers one person may own. */
export const MAX_OWNED_SERVERS = 20;
/** Channels one server may hold. */
export const MAX_CHANNELS_PER_SERVER = 50;

/** The answers the limits give; the Swedish text of each is in the dictionary's error list. */
export const TOO_MANY_REQUESTS = "You are doing that too fast. Try again in a moment";
/** The answer of a rule counted over an hour or ten minutes (the stored ones): the wait can be long, so it says so. */
export const TOO_MANY_TIMES = "You have done that too many times. Try again in a while";
export const TOO_MANY_SERVERS = `You can own at most ${MAX_OWNED_SERVERS} servers`;
export const TOO_MANY_CHANNELS = `A server holds at most ${MAX_CHANNELS_PER_SERVER} channels`;

// Held on globalThis like the bus, so every route bundle counts against the same calls.
interface Hits {
  at: number[];
  windowMs: number;
}
const globalForLimits = globalThis as unknown as {
  thecordRateHits?: Map<string, Hits>;
  thecordStreams?: Map<string, Stream[]>;
};
const hitsByKey: Map<string, Hits> = (globalForLimits.thecordRateHits ??= new Map());

/** Above this many keys remembered, the ones whose calls have all left their window are dropped. */
const SWEEP_ABOVE = 1000;

/**
 * Whether this person may make another call under a rule now. A call that is let through is counted; a refused one is
 * not, so a person who keeps trying is let in as soon as the oldest call leaves the window. `retryAfterMs` tells how
 * long that is. `bucket` names the rule, so each kind of call has its own count.
 */
export function takeRate(
  bucket: string,
  personId: string,
  rule: RateRule,
  now: number = Date.now(),
): { ok: true } | { ok: false; retryAfterMs: number } {
  const key = `${bucket}:${personId}`;
  const entry = hitsByKey.get(key) ?? { at: [], windowMs: rule.windowMs };
  while (entry.at.length > 0 && now - entry.at[0] >= rule.windowMs) entry.at.shift();
  if (entry.at.length >= rule.max) {
    return { ok: false, retryAfterMs: rule.windowMs - (now - entry.at[0]) };
  }
  if (hitsByKey.size >= SWEEP_ABOVE) {
    for (const [k, h] of hitsByKey) if (h.at.length === 0 || now - h.at[h.at.length - 1] >= h.windowMs) hitsByKey.delete(k);
  }
  entry.at.push(now);
  hitsByKey.set(key, entry);
  return { ok: true };
}

/** 429 with Retry-After (whole seconds, at least one) and `{ error, retryAfter }`; the client shows `error` in its language. */
export function tooManyRequests(retryAfterMs: number, error: string = TOO_MANY_REQUESTS): NextResponse {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return NextResponse.json({ error, retryAfter: seconds }, { status: 429, headers: { "Retry-After": String(seconds) } });
}

/** The refusal for a person over a rate rule, or null when the call may go on. */
export function rateRefusal(bucket: string, personId: string, rule: RateRule): NextResponse | null {
  const slot = takeRate(bucket, personId, rule);
  return slot.ok ? null : tooManyRequests(slot.retryAfterMs);
}

/**
 * What a stream says of itself beyond who it is for, so something that is not a chat stream (a voice connection, later) can
 * be held in the same list and closed by the same calls. All of it is optional: a stream with no `clerkId` is never asked
 * about at Clerk (a demo user's), and every stream is closed at its maximum age.
 */
export interface StreamMeta {
  /** What holds it: "server" (a server's stream), "me" (the person's own); a later consumer names itself. */
  kind?: string;
  /** The Clerk user id and the Clerk session it was opened under, which the stream guard asks Clerk about. */
  clerkId?: string;
  sessionId?: string | null;
  /** The SHA-256 of the browser's id, for the security event written when the session turns out to be over. */
  browserHash?: string | null;
  /** The browser's name and the place of the request that opened the stream, for the mail about a change the guard sees. */
  device?: string | null;
  place?: string | null;
}

/** A stream in the list, as the guard reads it. */
export interface OpenStream extends StreamMeta {
  personId: string;
  /** The server it belongs to; empty for one that is not to a server. */
  serverId: string;
  /** When it was registered, in milliseconds. */
  openedAt: number;
  close: () => void;
}
type Stream = OpenStream;
const streams: Map<string, Stream[]> = (globalForLimits.thecordStreams ??= new Map());

/**
 * Notes a live stream that is opening: `close` ends it. If the person already has the most they may have to this
 * server, or in all, their oldest one is closed first (the new one is the one they are using). Returns the call that
 * forgets this stream; it is safe to call more than once. A stream that is not to a server (the person's own) passes
 * `serverId` as null and counts only in the total.
 */
export function registerStream(personId: string, serverId: string | null, close: () => void, meta: StreamMeta = {}): () => void {
  const mine = streams.get(personId) ?? [];
  const entry: Stream = { ...meta, personId, serverId: serverId ?? "", openedAt: Date.now(), close };
  if (serverId !== null) {
    const here = mine.filter((s) => s.serverId === serverId);
    for (const old of here.slice(0, Math.max(0, here.length - MAX_STREAMS_PER_SERVER + 1))) evict(old);
  }
  const left = streams.get(personId) ?? [];
  for (const old of left.slice(0, Math.max(0, left.length - MAX_STREAMS_TOTAL + 1))) evict(old);

  const list = streams.get(personId) ?? [];
  list.push(entry);
  streams.set(personId, list);

  return () => forget(entry);
}

function forget(entry: Stream): void {
  const list = streams.get(entry.personId);
  if (!list) return;
  const next = list.filter((s) => s !== entry);
  if (next.length === 0) streams.delete(entry.personId);
  else streams.set(entry.personId, next);
}

function evict(entry: Stream): void {
  forget(entry);
  try {
    entry.close();
  } catch {
    // Already closed by the client going away.
  }
}

/** Every stream that is open, for the guard that asks Clerk about them. A copy: closing one does not change what was read. */
export function listStreams(): OpenStream[] {
  return [...streams.values()].flat();
}

/**
 * Closes the streams of one person that match, and forgets them. With `serverId` only the ones to that server (and what is
 * held for it, a voice room of the server too); without it all of the person's. `sessionId` narrows to one Clerk session, and
 * `kind` to one kind of stream. Returns how many were closed.
 */
export function closeStreams(personId: string, scope: { serverId?: string; sessionId?: string | null; kind?: string } = {}): number {
  const matching = (streams.get(personId) ?? []).filter(
    (s) =>
      (scope.serverId === undefined || s.serverId === scope.serverId) &&
      (scope.sessionId === undefined || s.sessionId === scope.sessionId) &&
      (scope.kind === undefined || s.kind === scope.kind),
  );
  for (const entry of matching) evict(entry);
  return matching.length;
}

/** Closes one stream that listStreams returned, and forgets it; safe when it has gone already. */
export function closeStream(entry: OpenStream): void {
  evict(entry);
}

/** Forget every count and stream: for tests. */
export function resetLimits(): void {
  hitsByKey.clear();
  streams.clear();
}
