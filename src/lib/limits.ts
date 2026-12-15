import { NextResponse } from "next/server";

/**
 * How fast and how much one person may send and create. Every number is here, and nowhere else; the README lists them.
 *
 * The app runs as one container (see the README), so the counts are kept in this process, like the bus and the typing
 * limit: nothing is stored, and a restart forgets them. A rule is `max` calls in any `windowMs`.
 */
export interface RateRule {
  max: number;
  windowMs: number;
}

/** Messages, in a server channel or a conversation. */
export const MESSAGE_RATE: RateRule = { max: 10, windowMs: 10_000 };
/** Reactions added. */
export const REACTION_RATE: RateRule = { max: 30, windowMs: 10_000 };
/** Searches. */
export const SEARCH_RATE: RateRule = { max: 10, windowMs: 10_000 };
/** Uploaded files, in a channel or a conversation. */
export const UPLOAD_RATE: RateRule = { max: 10, windowMs: 60_000 };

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

interface Stream {
  personId: string;
  serverId: string;
  close: () => void;
}
const streams: Map<string, Stream[]> = (globalForLimits.thecordStreams ??= new Map());

/**
 * Notes a live stream that is opening: `close` ends it. If the person already has the most they may have to this
 * server, or in all, their oldest one is closed first (the new one is the one they are using). Returns the call that
 * forgets this stream; it is safe to call more than once. A stream that is not to a server (the person's own) passes
 * `serverId` as null and counts only in the total.
 */
export function registerStream(personId: string, serverId: string | null, close: () => void): () => void {
  const mine = streams.get(personId) ?? [];
  const entry: Stream = { personId, serverId: serverId ?? "", close };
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

/** Forget every count and stream: for tests. */
export function resetLimits(): void {
  hitsByKey.clear();
  streams.clear();
}
