import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The application key: `TWO_FACTOR_KEY`, 32 random bytes as base64 (`openssl rand -base64 32`). It seals the TOTP secrets
 * and the email addresses (AES-256-GCM), keys the hash of the backup codes and of a suspended person's Clerk id, and signs the proof cookie, the chat ticket and the chat session cookie; each use gets its own key from HKDF, so
 * one use never reveals another's. There is no fallback value: without the key the factor cannot run, and a request
 * that needs it is refused (a 503), never let through.
 *
 * To change the key, move the old value to `TWO_FACTOR_KEY_PREVIOUS`. Everything new is sealed and signed with
 * `TWO_FACTOR_KEY` alone; what the old key made is still opened and accepted, and an authenticator secret is sealed again
 * under the new key the next time its code is taken. docs/engineering.md says when the old key can be removed.
 */
export class MissingKeyError extends Error {
  constructor(variable = "TWO_FACTOR_KEY") {
    super(`${variable} is not set (32 random bytes as base64)`);
    this.name = "MissingKeyError";
  }
}

function readKey(variable: "TWO_FACTOR_KEY" | "TWO_FACTOR_KEY_PREVIOUS"): Buffer | null {
  const raw = process.env[variable]?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length < 32) throw new MissingKeyError(variable);
  return key;
}

function currentKey(): Buffer {
  const key = readKey("TWO_FACTOR_KEY");
  if (!key) throw new MissingKeyError();
  return key;
}

/** The current key, followed by the one before it while that is still listed. */
function acceptedKeys(): Buffer[] {
  const current = currentKey();
  const previous = readKey("TWO_FACTOR_KEY_PREVIOUS");
  return previous ? [current, previous] : [current];
}

export type KeyPurpose = "totp-secret" | "email" | "email-lookup" | "backup-code" | "proof-cookie" | "chat-ticket" | "chat-session" | "suspended-clerk-id";

function derived(key: Buffer, purpose: KeyPurpose | "key-id", length = 32): Buffer {
  return Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), `thecord:2fa:${purpose}`, length));
}

/** Eight characters that name a key without telling anything of it. */
const keyId = (key: Buffer): string => derived(key, "key-id", 6).toString("base64url");

/** What is stored sealed. */
type SealPurpose = "totp-secret" | "email";

/**
 * `v1.<iv>.<tag>.<ciphertext>.<key id>` in base64url. `context` (the user id) is authenticated with it, so a sealed secret
 * cannot be moved to another row. A value sealed before the key id was written has the first four parts only.
 */
export function seal(plain: string, context: string, purpose: SealPurpose = "totp-secret"): string {
  const key = currentKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derived(key, purpose), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", ...[iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url")), keyId(key)].join(".");
}

export function open(sealed: string, context: string, purpose: SealPurpose = "totp-secret"): string {
  const [version, iv, tag, body] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || body === undefined) throw new Error("Unreadable sealed value");
  let failure: unknown;
  // The key id is not trusted to pick the key: GCM's tag says which one it was
  for (const key of acceptedKeys()) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", derived(key, purpose), Buffer.from(iv, "base64url"));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/** Whether a sealed value names the current key. One that does not is sealed again when it is next used. */
export const sealedWithCurrentKey = (sealed: string): boolean => sealed.split(".")[4] === keyId(currentKey());

type MacPurpose = Exclude<KeyPurpose, SealPurpose>;

const macWith = (key: Buffer, purpose: MacPurpose, data: string): string => createHmac("sha256", derived(key, purpose)).update(data).digest("base64url");

/** Signs with the current key. */
export function mac(purpose: MacPurpose, data: string): string {
  return macWith(currentKey(), purpose, data);
}

/** What `data` signs to under each accepted key, the current one first: for looking up a stored hash. */
export function acceptedMacs(purpose: MacPurpose, data: string): string[] {
  return acceptedKeys().map((key) => macWith(key, purpose, data));
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Whether an accepted key signed `data` as `signature`. */
export function verifyMac(purpose: MacPurpose, data: string, signature: string): boolean {
  return acceptedMacs(purpose, data).some((expected) => safeEqual(signature, expected));
}
