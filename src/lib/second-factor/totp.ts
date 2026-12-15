import { createHmac, randomBytes } from "node:crypto";
import { base32Decode, base32Encode } from "./base32";

/**
 * Time-based one-time passwords, RFC 6238 over RFC 4226: HMAC-SHA1, six digits, thirty-second steps, which is what every
 * authenticator app implements. Built on node:crypto's HMAC (D-0417 asks for an open-source library; none could be added to
 * this build, and the whole algorithm is the forty lines below, pinned by the RFC's own test vectors in totp.test.ts).
 */
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;

/** A new 160-bit secret (RFC 4226 recommends 160 bits), as base32. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** The code for one counter value (RFC 4226 section 5.3). */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hash = createHmac("sha1", secret).update(message).digest();
  const offset = hash[hash.length - 1] & 0x0f;
  const binary = ((hash[offset] & 0x7f) << 24) | (hash[offset + 1] << 16) | (hash[offset + 2] << 8) | hash[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export const stepAt = (at: number): number => Math.floor(at / 1000 / TOTP_STEP_SECONDS);

/**
 * The time step the code belongs to, or null. One step either side of now is accepted (a phone's clock is rarely exact),
 * and a step at or before `lastUsedStep` is refused, so a code that was seen once (over a shoulder, by a phishing page)
 * cannot be used again.
 */
export function matchTotp(base32Secret: string, code: string, at: number, lastUsedStep: number | null): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(base32Secret);
  const now = stepAt(at);
  let matched: number | null = null;
  // Every candidate is compared, so the time taken does not say which step (or whether any) matched.
  for (const step of [now - 1, now, now + 1]) {
    const expected = hotp(secret, step);
    let same = 0;
    for (let i = 0; i < expected.length; i++) same |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    if (same === 0 && (lastUsedStep === null || step > lastUsedStep)) matched = step;
  }
  return matched;
}

/**
 * The otpauth:// address an authenticator app reads from the QR code. The account label is the person's name, never their
 * email. The algorithm, the digits and the period are left out: SHA-1, six and thirty are every app's default, and a
 * shorter address makes a smaller, easier code to scan.
 */
export function otpauthUrl(base32Secret: string, label: string, issuer = "TheCord"): string {
  const name = encodeURIComponent(`${issuer}:${label}`);
  return `otpauth://totp/${name}?secret=${base32Secret}&issuer=${encodeURIComponent(issuer)}`;
}

/** The secret in groups of four, for a person who types it in. */
export const spacedSecret = (secret: string): string => secret.match(/.{1,4}/g)?.join(" ") ?? secret;
