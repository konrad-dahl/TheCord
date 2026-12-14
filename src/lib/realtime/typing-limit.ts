import { TYPING_INTERVAL_MS } from "./typing";

/**
 * The rate limit of POST /api/servers/[id]/channels/[channelId]/typing: one signal per member every three seconds.
 * The last accepted time per member is held in this process, like the bus; nothing is stored.
 */
// Held on globalThis like the bus, so every route bundle counts against the same times.
const globalForLimit = globalThis as unknown as { thecordTypingLimit?: Map<string, number> };
const lastAccepted: Map<string, number> = (globalForLimit.thecordTypingLimit ??= new Map());

/** Above this many members remembered, the ones whose interval has passed are dropped. */
const SWEEP_ABOVE = 500;

/**
 * Whether this member may send a typing signal now. An accepted call starts their interval; a refused one does not
 * extend it. `retryAfterMs` tells how long until the next one is accepted.
 */
export function takeTypingSlot(memberId: string, now: number = Date.now()): { ok: true } | { ok: false; retryAfterMs: number } {
  const last = lastAccepted.get(memberId);
  if (last !== undefined && now - last < TYPING_INTERVAL_MS) {
    return { ok: false, retryAfterMs: TYPING_INTERVAL_MS - (now - last) };
  }
  if (lastAccepted.size >= SWEEP_ABOVE) {
    for (const [id, at] of lastAccepted) if (now - at >= TYPING_INTERVAL_MS) lastAccepted.delete(id);
  }
  lastAccepted.set(memberId, now);
  return { ok: true };
}

/** Forget every interval: for tests. */
export function resetTypingLimit(): void {
  lastAccepted.clear();
}
