import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { MIN_FREE_DISK_BYTES } from "@/lib/attachments";
import { STORAGE_BUDGET_REACHED, STORAGE_FULL } from "@/lib/storage-words";
import { freeUploadBytes } from "@/lib/uploads";
import { Refused } from "./access";
import { DATABASE_SIZE_TTL_MS, MAX_DATABASE_BYTES, REMOVAL_BYTES_PER_DAY, STORED_BYTES_PER_DAY } from "./limits";

/**
 * What stops the encrypted store from filling the disk. Two things are asked, and the numbers are in limits.ts:
 *
 *  - how much one person has stored in the last day (`chargeStorage`), counted in RateCounter as the other stored limits are;
 *  - whether the database and the disk have room at all (`storageRoom`).
 *
 * The device goes by the `code` of a refusal (`isStorageRefusal`, src/lib/e2ee/api.ts) and the page shows its words (storage-words.ts).
 *
 * Taking somebody out of a group is a matter of security, so a commit that adds nobody is not asked for room and has a count of its own.
 */

const HOUR_MS = 60 * 60_000;
const DAY_HOURS = 24;

/** The two counts: commits that add nobody, and everything else. */
export type StorageKind = "stored" | "removal";
const KINDS: Record<StorageKind, { bucket: string; max: number }> = {
  stored: { bucket: "e2ee-bytes", max: STORED_BYTES_PER_DAY },
  removal: { bucket: "e2ee-removal-bytes", max: REMOVAL_BYTES_PER_DAY },
};

/**
 * Counts `bytes` against the person's day, inside the transaction that stores them and as its last step: over the budget it throws
 * `Refused` (429 with `Retry-After`), and what was stored, the group's new epoch and the count itself are rolled back together.
 * The day is the present hour and the 23 before it. Each hour is a row of its own (a bucket for each hour of the clock), so the oldest
 * hour falls out as the next begins. The statement locks the hour's row, so two writes at once are counted one after the other.
 */
export async function chargeStorage(tx: Prisma.TransactionClient, userId: string, bytes: number, kind: StorageKind = "stored", now: number = Date.now()): Promise<void> {
  const { bucket, max } = KINDS[kind];
  const hour = Math.floor(now / HOUR_MS);
  const opened = BigInt(hour * HOUR_MS);
  const slot = `${bucket}:${hour % DAY_HOURS}`;
  await tx.$queryRaw`
    INSERT INTO "RateCounter" ("userId", "bucket", "windowStart", "count")
    VALUES (${userId}, ${slot}, ${opened}::bigint, ${bytes}::int)
    ON CONFLICT ("userId", "bucket") DO UPDATE SET
      "count" = CASE WHEN "RateCounter"."windowStart" = EXCLUDED."windowStart" THEN "RateCounter"."count" + EXCLUDED."count" ELSE EXCLUDED."count" END,
      "windowStart" = EXCLUDED."windowStart"
    RETURNING "count"`;
  const hours = await tx.rateCounter.findMany({
    where: { userId, bucket: { startsWith: `${bucket}:` }, windowStart: { gt: BigInt((hour - DAY_HOURS) * HOUR_MS) } },
    orderBy: { windowStart: "asc" },
    select: { windowStart: true, count: true },
  });
  let over = hours.reduce((sum, row) => sum + row.count, 0) - max;
  if (over <= 0) return;
  // The write fits once enough of the oldest hours have fallen out of the day
  let wait = HOUR_MS;
  for (const row of hours) {
    over -= row.count;
    wait = Number(row.windowStart) + DAY_HOURS * HOUR_MS - now;
    if (over <= 0) break;
  }
  const retryAfter = Math.max(1, Math.ceil(wait / 1000));
  throw new Refused(NextResponse.json({ error: STORAGE_BUDGET_REACHED, code: "storage_budget", retryAfter }, { status: 429, headers: { "Retry-After": String(retryAfter) } }));
}

const globalForStorage = globalThis as unknown as { thecordDatabaseSize?: { at: number; bytes: Promise<number | null> } };

/** The size of the database, asked at most once a minute; null when it cannot be asked. */
function databaseBytes(now: number): Promise<number | null> {
  const known = globalForStorage.thecordDatabaseSize;
  if (known && now - known.at < DATABASE_SIZE_TTL_MS) return known.bytes;
  const ask = async () => {
    try {
      const [row] = await prisma.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`;
      return row ? Number(row.size) : null;
    } catch (error) {
      console.error("Could not read the size of the database:", error);
      return null;
    }
  };
  const bytes = ask();
  globalForStorage.thecordDatabaseSize = { at: now, bytes };
  return bytes;
}

/**
 * The 507 while the database is at its ceiling or the disk is nearly full, or null when there is room. A size that cannot be read lets the
 * write go on, as it does for uploads: a refusal on a guess would stop every message.
 */
export async function storageRoom(now: number = Date.now()): Promise<NextResponse | null> {
  const [database, free] = await Promise.all([databaseBytes(now), freeUploadBytes()]);
  if ((database === null || database < MAX_DATABASE_BYTES) && (free === null || free >= MIN_FREE_DISK_BYTES)) return null;
  return NextResponse.json({ error: STORAGE_FULL, code: "storage_full" }, { status: 507 });
}

/** Forgets the size that was read: for tests. */
export function resetStorageRoom(): void {
  delete globalForStorage.thecordDatabaseSize;
}
