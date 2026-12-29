import { randomInt } from "node:crypto";
import { BACKUP_CODE_COUNT } from "./config";
import { acceptedMacs, mac } from "./crypto";

// No 0, 1, i, l or o: a code read off a sheet of paper has no look-alikes.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function oneCode(): string {
  let out = "";
  for (let i = 0; i < 10; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

/** Ten new codes, `xxxxx-xxxxx` (about 50 bits each). They are shown once; only a keyed hash of each is stored. */
export function newBackupCodes(count = BACKUP_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) codes.add(oneCode());
  return [...codes];
}

/** What a typed code is compared as: no case, no dash, no spaces. */
export const normalizeBackupCode = (code: string): string => code.toLowerCase().replace(/[^a-z0-9]/g, "");

export const looksLikeBackupCode = (code: string): boolean => normalizeBackupCode(code).length === 10;

const hashed = (userId: string, code: string): string => `${userId}:${normalizeBackupCode(code)}`;

/** The hash a new code is stored as. */
export const hashBackupCode = (userId: string, code: string): string => mac("backup-code", hashed(userId, code));

/** Every hash a typed code may be stored as. The code itself is not kept, so one made under the previous key keeps that key's hash. */
export const backupCodeHashes = (userId: string, code: string): string[] => acceptedMacs("backup-code", hashed(userId, code));
