import { chatSplit } from "../chat-origin";

/**
 * TheCord's own second factor (D-0417: Clerk's MFA is paid and instance-wide, and the Clerk instance is shared with other
 * projects, so nothing here touches Clerk's settings). Every number the factor depends on is named here once.
 */

/** A proof younger than this lets a destructive action through (Clerk's own "reverification" uses the same ten minutes). */
export const FRESH_PROOF_MS = 10 * 60 * 1000;

/** How long a session's proof lasts without use; every use renews it. */
export const SESSION_PROOF_MS = 12 * 60 * 60 * 1000;

/** The proof cookie is written again on use only when it is older than this, so a busy page does not set a cookie on every call. */
export const PROOF_RENEW_AFTER_MS = 60 * 60 * 1000;

export const PROOF_COOKIE = "thecord_2fa";

/** Wrong codes allowed before the factor locks, and for how long it stays locked. */
export const MAX_CODE_ATTEMPTS = 5;
export const LOCK_MS = 15 * 60 * 1000;

export const MAX_PASSKEYS = 10;
export const BACKUP_CODE_COUNT = 10;
export const CHALLENGE_TTL_MS = 2 * 60 * 1000;
export const PASSKEY_NAME_MAX = 40;

/**
 * The one exemption: the demo login of a development or test process. `AUTH_DEMO_IN_PRODUCTION=yes` lets a production
 * build run the demo login (a preview), and that build asks for the second factor like any other: demo mode skips
 * nothing in production. Read on each call, so a test can switch the mode.
 */
export function secondFactorExempt(env: Record<string, string | undefined> = process.env): boolean {
  return env.NEXT_PUBLIC_AUTH_MODE === "demo" && env.NODE_ENV !== "production";
}

/**
 * The WebAuthn relying party: the host name of TheCord, and the origins a browser may sign for it. With the chat origin on, it
 * is one of them: a passkey is bound to the id (`thecord.konradsystems.se`), and WebAuthn lets a page on any host under that
 * id use it, so the check and the set-up that run on the chat origin sign for the same relying party.
 */
export function relyingParty(env: Record<string, string | undefined> = process.env): { id: string; name: string; origins: string[] } {
  const production = env.NODE_ENV === "production";
  const id = (env.WEBAUTHN_RP_ID ?? (production ? "thecord.konradsystems.se" : "localhost")).trim().toLowerCase();
  const listed = (env.WEBAUTHN_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, "").toLowerCase())
    .filter(Boolean);
  const origins = listed.length > 0 ? listed : [production ? `https://${id}` : "http://localhost:3000"];
  const chat = chatSplit(env)?.chat.toLowerCase();
  if (chat && !origins.includes(chat)) origins.push(chat);
  return { id, name: "TheCord", origins };
}
