import { randomInt } from "node:crypto";
import { BACKUP_CODE_COUNT } from "./config";
import { mac } from "./crypto";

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

export const hashBackupCode = (userId: string, code: string): string => mac("backup-code", `${userId}:${normalizeBackupCode(code)}`);
