import { isClerkUserId } from "./clerk-api";
import { prisma } from "./prisma";
import { acceptedMacs, mac } from "./second-factor/crypto";
import { isSuspended, type Suspension } from "./suspension";

/**
 * Deleting an account does not end its suspension. The row goes, and with it everything that says who the person is; what stays
 * is a keyed hash of their Clerk user id with the suspension's dates and reason (the SuspensionAfterDeletion table), written in
 * the transaction that deletes the row. A signed-in person with no row is looked up here before they are given an account
 * (src/lib/auth.ts), so whoever deletes their data and signs in again still reads that they are suspended, and no row is made.
 *
 * It is the same Clerk user or nobody: a person who also deletes their Clerk user and makes a new one is not recognised. The hash
 * goes when the suspension ends, and after KEPT_MONTHS for one with no end.
 */

/** How long after the deletion a suspension with no end is remembered. */
export const KEPT_MONTHS = 12;

/** Thrown by the user store for a person whose deleted account was suspended and would still be. No row is written. */
export class SuspendedReturnError extends Error {
  constructor(readonly suspension: Suspension) {
    super("account_suspended");
    this.name = "SuspendedReturnError";
  }
}

function endAfterDeletion(until: Date | null, now: Date): Date {
  if (until) return until;
  const end = new Date(now);
  end.setUTCMonth(end.getUTCMonth() + KEPT_MONTHS);
  return end;
}

/** What the transaction that deletes this account also writes: nothing, unless the account is suspended now. */
export function keepSuspension(user: Suspension & { clerkId: string }, now: Date = new Date()) {
  if (!isSuspended(user, now) || !isClerkUserId(user.clerkId)) return [];
  const clerkIdHash = mac("suspended-clerk-id", user.clerkId);
  const kept = { id: user.id, suspendedAt: user.suspendedAt as Date, suspendedUntil: endAfterDeletion(user.suspendedUntil, now), suspensionReason: user.suspensionReason };
  // An older one that has ended and is not cleared away yet is replaced
  return [prisma.suspensionAfterDeletion.upsert({ where: { clerkIdHash }, create: { clerkIdHash, ...kept }, update: kept })];
}

/** The suspension that still runs for a Clerk user who has no account, or null. */
export async function suspensionOfDeleted(clerkId: string, now: Date = new Date()): Promise<Suspension | null> {
  return prisma.suspensionAfterDeletion.findFirst({
    where: { clerkIdHash: { in: acceptedMacs("suspended-clerk-id", clerkId) }, suspendedUntil: { gt: now } },
    select: { id: true, suspendedAt: true, suspendedUntil: true, suspensionReason: true },
  });
}

/** Deletes the ones that have ended. Runs once a day with the security log's clean-up (src/lib/security-events.ts). */
export async function purgeEndedSuspensions(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.suspensionAfterDeletion.deleteMany({ where: { suspendedUntil: { lte: now } } });
  return count;
}
