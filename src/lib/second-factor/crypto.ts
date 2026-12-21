import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The application key: `TWO_FACTOR_KEY`, 32 random bytes as base64 (`openssl rand -base64 32`). It seals the TOTP secrets
 * (AES-256-GCM), keys the hash of the backup codes and signs the proof cookie, the chat ticket and the chat session cookie; each use gets its own key from HKDF, so
 * one use never reveals another's. There is no fallback value: without the key the factor cannot run, and a request
 * that needs it is refused (a 503), never let through.
 */
export class MissingKeyError extends Error {
  constructor() {
    super("TWO_FACTOR_KEY is not set (32 random bytes as base64)");
    this.name = "MissingKeyError";
  }
}

function master(env: Record<string, string | undefined> = process.env): Buffer {
  const raw = env.TWO_FACTOR_KEY?.trim();
  if (!raw) throw new MissingKeyError();
  const key = Buffer.from(raw, "base64");
  if (key.length < 32) throw new MissingKeyError();
  return key;
}

export type KeyPurpose = "totp-secret" | "backup-code" | "proof-cookie" | "chat-ticket" | "chat-session";

function derived(purpose: KeyPurpose): Buffer {
  return Buffer.from(hkdfSync("sha256", master(), Buffer.alloc(0), `thecord:2fa:${purpose}`, 32));
}

/** `v1.<iv>.<tag>.<ciphertext>` in base64url. `context` (the user id) is authenticated with it, so a sealed secret cannot be moved to another row. */
export function seal(plain: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derived("totp-secret"), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), body].map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

export function open(sealed: string, context: string): string {
  const [version, iv, tag, body] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || body === undefined) throw new Error("Unreadable sealed value");
  const decipher = createDecipheriv("aes-256-gcm", derived("totp-secret"), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}

export function mac(purpose: Exclude<KeyPurpose, "totp-secret">, data: string): string {
  return createHmac("sha256", derived(purpose)).update(data).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
