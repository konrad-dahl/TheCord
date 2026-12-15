import { FRESH_PROOF_MS, PROOF_COOKIE, PROOF_RENEW_AFTER_MS, SESSION_PROOF_MS } from "./config";
import { mac, safeEqual } from "./crypto";

/**
 * The proof that a Clerk session passed the second factor: a signed, HTTP-only cookie that names the person and the Clerk
 * session id it was given for. Clerk's session ending, or a new sign-in (a new session id), makes it worthless; so does
 * moving it to another person's browser session. Two times travel in it:
 *
 *  - `verifiedAt` is when a factor was last checked. It moves only when the person checks one again, and it is what the
 *    ten-minute rule of the destructive routes reads;
 *  - `renewedAt` is when the cookie was last written. The proof lasts twelve hours from it, and any request that uses it
 *    writes it again (an hour after the last write, not on every call), so the proof runs out after twelve hours of no use.
 */
export interface Proof {
  userId: string;
  sessionId: string;
  verifiedAt: number;
  renewedAt: number;
}

const encode = (proof: Proof): string => {
  const body = Buffer.from(JSON.stringify([1, proof.userId, proof.sessionId, proof.verifiedAt, proof.renewedAt])).toString("base64url");
  return `${body}.${mac("proof-cookie", body)}`;
};

export const signProof = encode;

function decode(value: string): Proof | null {
  const [body, signature, extra] = value.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, mac("proof-cookie", body))) return null;
  try {
    const [version, userId, sessionId, verifiedAt, renewedAt] = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as unknown[];
    if (version !== 1 || typeof userId !== "string" || typeof sessionId !== "string" || typeof verifiedAt !== "number" || typeof renewedAt !== "number") return null;
    return { userId, sessionId, verifiedAt, renewedAt };
  } catch {
    return null;
  }
}

function cookieFrom(headers: Headers, name: string): string | null {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** The proof this request carries for this person and session, or null when there is none, it is for another, or it has run out. */
export function readProof(headers: Headers, userId: string, sessionId: string, now: number): Proof | null {
  const raw = cookieFrom(headers, PROOF_COOKIE);
  if (!raw) return null;
  const proof = decode(raw);
  if (!proof || proof.userId !== userId || proof.sessionId !== sessionId) return null;
  if (now - proof.renewedAt >= SESSION_PROOF_MS || proof.renewedAt > now + 60_000 || proof.verifiedAt > now + 60_000) return null;
  return proof;
}

export const isFresh = (proof: Proof, now: number): boolean => now - proof.verifiedAt < FRESH_PROOF_MS;
export const needsRenewal = (proof: Proof, now: number): boolean => now - proof.renewedAt >= PROOF_RENEW_AFTER_MS;

export function cookieOptions(env: Record<string, string | undefined> = process.env) {
  return { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge: SESSION_PROOF_MS / 1000 };
}
