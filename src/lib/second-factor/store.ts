import { prisma } from "@/lib/prisma";
import { BACKUP_CODE_COUNT, CHALLENGE_TTL_MS, LOCK_MS, MAX_CODE_ATTEMPTS } from "./config";
import { newBackupCodes, hashBackupCode, looksLikeBackupCode } from "./backup-codes";
import { open, seal } from "./crypto";
import { matchTotp, newTotpSecret } from "./totp";
import { newChallenge } from "./webauthn";

/** The database side of the second factor. Everything is keyed on User.id. */

export interface FactorStatus {
  totp: boolean;
  passkeys: number;
  backupCodesLeft: number;
}

export const hasAnyFactor = (status: FactorStatus): boolean => status.totp || status.passkeys > 0;

export async function factorStatus(userId: string): Promise<FactorStatus> {
  const [row, passkeys] = await Promise.all([
    prisma.twoFactor.findUnique({ where: { userId }, select: { confirmedAt: true } }),
    prisma.passkey.count({ where: { userId } }),
  ]);
  const totp = Boolean(row?.confirmedAt);
  const backupCodesLeft = totp ? await prisma.twoFactorBackupCode.count({ where: { userId, usedAt: null } }) : 0;
  return { totp, passkeys, backupCodesLeft };
}

/** The cheap form the gate asks on every request: is there any factor at all. */
export async function hasFactor(userId: string): Promise<boolean> {
  const [row, passkeys] = await Promise.all([
    prisma.twoFactor.findUnique({ where: { userId }, select: { confirmedAt: true } }),
    prisma.passkey.count({ where: { userId } }),
  ]);
  return Boolean(row?.confirmedAt) || passkeys > 0;
}

export type CodeResult = { ok: true } | { ok: false; reason: "invalid" | "none" } | { ok: false; reason: "locked"; retryAt: Date };

/**
 * Spends one of the five tries, before the code is looked at, so that many requests at once cannot get more than five
 * looks between them. The row's counter and lock are shared by the app code and the backup codes.
 */
async function takeAttempt(userId: string, now: Date): Promise<{ ok: true } | { ok: false; reason: "none" } | { ok: false; reason: "locked"; retryAt: Date }> {
  const existing = await prisma.twoFactor.findUnique({ where: { userId }, select: { lockedUntil: true } });
  if (!existing) return { ok: false, reason: "none" };
  if (existing.lockedUntil && existing.lockedUntil > now) return { ok: false, reason: "locked", retryAt: existing.lockedUntil };
  const row = await prisma.twoFactor.update({ where: { userId }, data: { failedAttempts: { increment: 1 } }, select: { failedAttempts: true, lockedUntil: true } });
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, reason: "locked", retryAt: row.lockedUntil };
  if (row.failedAttempts > MAX_CODE_ATTEMPTS) {
    const retryAt = new Date(now.getTime() + LOCK_MS);
    await prisma.twoFactor.update({ where: { userId }, data: { lockedUntil: retryAt, failedAttempts: 0 } });
    return { ok: false, reason: "locked", retryAt };
  }
  return { ok: true };
}

async function failed(userId: string, now: Date): Promise<CodeResult> {
  const row = await prisma.twoFactor.findUnique({ where: { userId }, select: { failedAttempts: true } });
  if (row && row.failedAttempts >= MAX_CODE_ATTEMPTS) {
    const retryAt = new Date(now.getTime() + LOCK_MS);
    await prisma.twoFactor.update({ where: { userId }, data: { lockedUntil: retryAt, failedAttempts: 0 } });
    return { ok: false, reason: "locked", retryAt };
  }
  return { ok: false, reason: "invalid" };
}

async function succeeded(userId: string): Promise<CodeResult> {
  await prisma.twoFactor.update({ where: { userId }, data: { failedAttempts: 0, lockedUntil: null } });
  return { ok: true };
}

/** Checks a six-digit code from the app (or, when the text has the shape of one, a backup code). A confirmed factor is needed unless `allowPending`. */
export async function checkCode(userId: string, code: string, now: Date, options: { allowPending?: boolean; backup?: boolean } = {}): Promise<CodeResult> {
  const taken = await takeAttempt(userId, now);
  if (!taken.ok) return taken;
  const row = await prisma.twoFactor.findUnique({ where: { userId } });
  if (!row || (!row.confirmedAt && !options.allowPending)) return { ok: false, reason: "none" };
  const text = code.trim();
  if (looksLikeBackupCode(text) && !/^\d{6}$/.test(text)) {
    if (options.backup === false || !row.confirmedAt) return failed(userId, now);
    const used = await prisma.twoFactorBackupCode.updateMany({ where: { userId, hash: hashBackupCode(userId, text), usedAt: null }, data: { usedAt: now } });
    return used.count === 1 ? succeeded(userId) : failed(userId, now);
  }
  const step = matchTotp(open(row.secret, userId), text.replace(/\s/g, ""), now.getTime(), row.lastUsedStep);
  if (step === null) return failed(userId, now);
  // The step is written only if nobody got to it first: two requests with the same code cannot both pass.
  const claimed = await prisma.twoFactor.updateMany({ where: { userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] }, data: { lastUsedStep: step } });
  return claimed.count === 1 ? succeeded(userId) : failed(userId, now);
}

/** Starts (or restarts) an enrolment: a new secret, kept sealed and unconfirmed. Refused when the factor is already on. */
export async function beginTotp(userId: string): Promise<{ secret: string } | null> {
  const row = await prisma.twoFactor.findUnique({ where: { userId }, select: { confirmedAt: true } });
  if (row?.confirmedAt) return null;
  const secret = newTotpSecret();
  const data = { secret: seal(secret, userId), confirmedAt: null, lastUsedStep: null, failedAttempts: 0, lockedUntil: null };
  await prisma.twoFactor.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return { secret };
}

/** Replaces every backup code of the person with ten new ones, and returns them; this is the only time they exist in the clear. */
export async function replaceBackupCodes(userId: string): Promise<string[]> {
  const codes = newBackupCodes(BACKUP_CODE_COUNT);
  await prisma.$transaction([
    prisma.twoFactorBackupCode.deleteMany({ where: { userId } }),
    prisma.twoFactorBackupCode.createMany({ data: codes.map((code) => ({ userId, hash: hashBackupCode(userId, code) })) }),
  ]);
  return codes;
}

export async function confirmTotp(userId: string, now: Date): Promise<string[]> {
  await prisma.twoFactor.update({ where: { userId }, data: { confirmedAt: now } });
  return replaceBackupCodes(userId);
}

export async function removeTotp(userId: string): Promise<void> {
  await prisma.$transaction([prisma.twoFactorBackupCode.deleteMany({ where: { userId } }), prisma.twoFactor.deleteMany({ where: { userId } })]);
}

/** A passkey challenge: one per person and purpose, replaced by the next, used once, good for two minutes. */
export async function issueChallenge(userId: string, purpose: "register" | "assert", now: Date): Promise<string> {
  const challenge = newChallenge();
  const data = { challenge, expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS) };
  await prisma.webauthnChallenge.upsert({ where: { userId_purpose: { userId, purpose } }, create: { userId, purpose, ...data }, update: data });
  return challenge;
}

/** Takes the challenge out: whoever gets the row is the one use, and a challenge past its two minutes is refused. */
export async function consumeChallenge(userId: string, purpose: "register" | "assert", now: Date): Promise<string | null> {
  const row = await prisma.webauthnChallenge.findUnique({ where: { userId_purpose: { userId, purpose } } });
  if (!row) return null;
  const taken = await prisma.webauthnChallenge.deleteMany({ where: { id: row.id } });
  if (taken.count !== 1 || row.expiresAt <= now) return null;
  return row.challenge;
}

export interface PasskeyView {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  transports: string[];
  backedUp: boolean;
  prfEnabled: boolean;
}

/** What the person sees of a passkey; never the key or the credential id. */
export async function listPasskeys(userId: string): Promise<PasskeyView[]> {
  return prisma.passkey.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, createdAt: true, lastUsedAt: true, transports: true, backedUp: true, prfEnabled: true },
  });
}
