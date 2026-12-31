import type { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { TOO_MANY_TIMES, tooManyRequests, type RateRule } from "@/lib/limits";

/**
 * The limits whose counts are in the database (RateCounter), for what a person could keep doing for hours: opening
 * conversations, setting a profile picture, exporting the data, joining servers, moderating. A restart of the container does not
 * reset them. The numbers are in src/lib/limits.ts, with the others.
 *
 * It is a fixed window per person and kind of action: the first call opens a window of `windowMs`, the calls in it are
 * counted, and the first call after it opens the next. One statement does the whole step (insert the row, or open a new
 * window, or add one), so two calls at once cannot both read the same count. A call past `max` is refused and counted
 * all the same; that does not stretch the window, which ends when it was going to.
 */

/** Rows whose window ended longer ago than this are removed; the longest rule is a day. */
const KEEP_AFTER_END_MS = 24 * 60 * 60_000;
/** The clean-up runs at most this often in a process. */
const SWEEP_EVERY_MS = 10 * 60_000;
let lastSweep = 0;
let lastCallerSweep = 0;

/**
 * Whether this person may make another call under a rule now. `bucket` names the rule, so each kind of call has its own
 * count. A call that is let through is counted.
 */
export async function takeStoredRate(
  bucket: string,
  personId: string,
  rule: RateRule,
  now: number = Date.now(),
): Promise<{ ok: true } | { ok: false; retryAfterMs: number }> {
  const opened = BigInt(now);
  const expired = BigInt(now - rule.windowMs);
  const rows = await prisma.$queryRaw<{ windowStart: bigint; count: number }[]>`
    INSERT INTO "RateCounter" ("userId", "bucket", "windowStart", "count")
    VALUES (${personId}, ${bucket}, ${opened}::bigint, 1)
    ON CONFLICT ("userId", "bucket") DO UPDATE SET
      "windowStart" = CASE WHEN "RateCounter"."windowStart" <= ${expired}::bigint THEN ${opened}::bigint ELSE "RateCounter"."windowStart" END,
      "count" = CASE WHEN "RateCounter"."windowStart" <= ${expired}::bigint THEN 1 ELSE "RateCounter"."count" + 1 END
    RETURNING "windowStart", "count"`;

  if (now - lastSweep >= SWEEP_EVERY_MS) {
    lastSweep = now;
    await prisma.rateCounter
      .deleteMany({ where: { windowStart: { lt: BigInt(now - KEEP_AFTER_END_MS) } } })
      .catch((error: unknown) => console.error("Rate counter clean-up:", error));
    // Those of callers go here too: with the beta open nobody signs up for the newsletter, and nothing else would take away the last ones
    await prisma.callerRateCounter
      .deleteMany({ where: { windowStart: { lt: BigInt(now - KEEP_AFTER_END_MS) } } })
      .catch((error: unknown) => console.error("Caller rate counter clean-up:", error));
  }

  const row = rows[0];
  if (!row) throw new Error("The rate counter returned no row");
  if (Number(row.count) <= rule.max) return { ok: true };
  return { ok: false, retryAfterMs: Number(row.windowStart) + rule.windowMs - now };
}

/**
 * The same window for a caller who has no account (the newsletter sign-up of the closed beta, src/lib/beta.ts): the key is
 * `callerKey(headers)`, a keyed hash of the caller's network address, and the counts are in CallerRateCounter, which has no User to point
 * at. The statement, the clean-up and the verdict are those of takeStoredRate.
 */
export async function takeCallerRate(
  bucket: string,
  caller: string,
  rule: RateRule,
  now: number = Date.now(),
): Promise<{ ok: true } | { ok: false; retryAfterMs: number }> {
  const opened = BigInt(now);
  const expired = BigInt(now - rule.windowMs);
  const rows = await prisma.$queryRaw<{ windowStart: bigint; count: number }[]>`
    INSERT INTO "CallerRateCounter" ("callerKey", "bucket", "windowStart", "count")
    VALUES (${caller}, ${bucket}, ${opened}::bigint, 1)
    ON CONFLICT ("callerKey", "bucket") DO UPDATE SET
      "windowStart" = CASE WHEN "CallerRateCounter"."windowStart" <= ${expired}::bigint THEN ${opened}::bigint ELSE "CallerRateCounter"."windowStart" END,
      "count" = CASE WHEN "CallerRateCounter"."windowStart" <= ${expired}::bigint THEN 1 ELSE "CallerRateCounter"."count" + 1 END
    RETURNING "windowStart", "count"`;

  if (now - lastCallerSweep >= SWEEP_EVERY_MS) {
    lastCallerSweep = now;
    await prisma.callerRateCounter
      .deleteMany({ where: { windowStart: { lt: BigInt(now - KEEP_AFTER_END_MS) } } })
      .catch((error: unknown) => console.error("Caller rate counter clean-up:", error));
  }

  const row = rows[0];
  if (!row) throw new Error("The caller rate counter returned no row");
  if (Number(row.count) <= rule.max) return { ok: true };
  return { ok: false, retryAfterMs: Number(row.windowStart) + rule.windowMs - now };
}

/** The 429 for a caller over a stored rule, or null when the call may go on. */
export async function callerRateRefusal(bucket: string, caller: string, rule: RateRule): Promise<NextResponse | null> {
  const slot = await takeCallerRate(bucket, caller, rule);
  return slot.ok ? null : tooManyRequests(slot.retryAfterMs, TOO_MANY_TIMES);
}

/** The 429 for a person over a stored rule (with `Retry-After`), or null when the call may go on. */
export async function storedRateRefusal(bucket: string, personId: string, rule: RateRule): Promise<NextResponse | null> {
  const slot = await takeStoredRate(bucket, personId, rule);
  return slot.ok ? null : tooManyRequests(slot.retryAfterMs, TOO_MANY_TIMES);
}
