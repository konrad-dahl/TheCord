import { createHash, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { RECOVERY_LOCK_MS, RECOVERY_MAX_WRONG } from "./limits";

/** SHA-256 of a proof: all the server keeps of it. */
export const verifierOf = (proof: Uint8Array): Buffer => createHash("sha256").update(proof).digest();

export const sameVerifier = (stored: Uint8Array, shown: Buffer): boolean => {
  const a = Buffer.from(stored);
  return a.length === shown.length && timingSafeEqual(a, shown);
};

export type Attempt = { ok: true } | { ok: false; reason: "none" } | { ok: false; reason: "locked"; retryAt: Date };

/**
 * Spends one of the ten tries, before the proof is looked at, so that many requests at once cannot get more than ten looks
 * between them (the counter is one `increment` in the database, and each request reads the number its own increment made).
 * A locked blob is refused without a look, and a try past the tenth locks it.
 */
export async function takeAttempt(userId: string, now: Date): Promise<Attempt> {
  const existing = await prisma.e2eeRecovery.findUnique({ where: { userId }, select: { lockedUntil: true } });
  if (!existing) return { ok: false, reason: "none" };
  if (existing.lockedUntil && existing.lockedUntil > now) return { ok: false, reason: "locked", retryAt: existing.lockedUntil };
  const row = await prisma.e2eeRecovery.update({ where: { userId }, data: { failedAttempts: { increment: 1 } }, select: { failedAttempts: true } });
  if (row.failedAttempts > RECOVERY_MAX_WRONG) return lock(userId, now);
  return { ok: true };
}

async function lock(userId: string, now: Date): Promise<Attempt> {
  const retryAt = new Date(now.getTime() + RECOVERY_LOCK_MS);
  await prisma.e2eeRecovery.update({ where: { userId }, data: { lockedUntil: retryAt, failedAttempts: 0 } });
  return { ok: false, reason: "locked", retryAt };
}

/** A proof that did not match: the tenth of them in a row locks the blob, and the time the lock ends is answered; otherwise null. */
export async function wrongProof(userId: string, now: Date): Promise<Date | null> {
  const row = await prisma.e2eeRecovery.findUnique({ where: { userId }, select: { failedAttempts: true } });
  if (row && row.failedAttempts >= RECOVERY_MAX_WRONG) {
    const locked = await lock(userId, now);
    return locked.ok === false && locked.reason === "locked" ? locked.retryAt : null;
  }
  return null;
}

export async function rightProof(userId: string): Promise<void> {
  await prisma.e2eeRecovery.update({ where: { userId }, data: { failedAttempts: 0, lockedUntil: null } });
}
