import { createHmac } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * The closed beta. While `BETA_CLOSED` is on, TheCord lets in only the testers: Clerk is one instance shared by every
 * konradsystems.se project and its settings stay as they are (D-0417), so Clerk may still sign a stranger in, and this file
 * is where TheCord then lets that person nowhere.
 *
 *  - `BETA_CLOSED`: unset, empty, `false`, `0`, `no` or `off` leaves the app as it is; any other value closes it. A typo
 *    therefore closes the app and does not open it.
 *  - `TESTER_EMAILS`: comma or space separated addresses, each compared exactly with the person's verified email, in any case.
 *  - `TESTER_DOMAINS`: comma or space separated domains (`konradsystems.se`, with or without a leading @), each compared
 *    exactly with the part after the @ of the verified email, in any case. A subdomain is not the domain.
 *
 * With the beta closed and both lists empty nobody is let in. The demo login of a development process is the one exemption.
 * The variables are read on every call, so a test can switch them.
 */

type Env = Record<string, string | undefined>;

const OFF = new Set(["", "false", "0", "no", "off"]);

/** True when the beta is closed: only the listed testers may use the app. */
export function isBetaClosed(env: Env = process.env): boolean {
  return !OFF.has((env.BETA_CLOSED ?? "").trim().toLowerCase());
}

const words = (value: string | undefined): string[] =>
  (value ?? "")
    .split(/[\s,;]+/)
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);

/** Where the person's address is split: exactly one @ with something on each side, or it is no address. */
function parts(email: string): { local: string; domain: string } | null {
  const pieces = email.trim().toLowerCase().split("@");
  if (pieces.length !== 2 || !pieces[0] || !pieces[1]) return null;
  return { local: pieces[0], domain: pieces[1] };
}

/** Whether a verified email address is a tester's: listed by address, or at a listed domain. */
export function isTesterEmail(email: string | null | undefined, env: Env = process.env): boolean {
  if (!email) return false;
  const address = parts(email);
  if (!address) return false;
  if (words(env.TESTER_EMAILS).includes(`${address.local}@${address.domain}`)) return true;
  return words(env.TESTER_DOMAINS)
    .map((domain) => domain.replace(/^@/, ""))
    .includes(address.domain);
}

/**
 * The demo login of a development or test process: the one exemption. A production build has none, whatever it is told
 * (src/lib/second-factor/config.ts holds the same rule for the second factor).
 */
export function betaExempt(env: Env = process.env): boolean {
  return env.NEXT_PUBLIC_AUTH_MODE === "demo" && env.NODE_ENV !== "production";
}

/** True when this person must be turned away: the beta is closed, they are not exempt and their address is not a tester's. */
export function isBetaRefused(email: string | null | undefined, env: Env = process.env): boolean {
  if (!isBetaClosed(env) || betaExempt(env)) return false;
  return !isTesterEmail(email, env);
}

/** Thrown by the user store when it is asked to make an account for someone who is not a tester. No row is written. */
export class BetaClosedError extends Error {
  constructor() {
    super("beta_closed");
    this.name = "BetaClosedError";
  }
}

/** The 403 every route answers to a signed-in person who is not a tester. */
export const betaClosedRefusal = (): NextResponse => NextResponse.json({ error: "beta_closed" }, { status: 403 });

// ---- the newsletter sign-up --------------------------------------------------------------------------------------------

/**
 * The version of the consent line beside the sign-up form, stored with each address. Change it whenever the line (in the
 * dictionary, `landing.beta.consent`) changes in meaning, so every row says which words the person agreed to.
 */
export const WAITLIST_CONSENT_VERSION = "2026-12-15";

/** How many sign-ups one caller may make, and in what window. Counted in the database (src/lib/stored-limits.ts). */
export const WAITLIST_RATE = { max: 5, windowMs: 60 * 60_000 };

/** The name of the rate rule in RateCounter. */
export const WAITLIST_BUCKET = "waitlist";

/** The variable that holds the server secret behind callerKey: 32 or more characters, `openssl rand -base64 32` makes one. */
export const CALLER_KEY_VARIABLE = "CALLER_HASH_KEY";

/** The key a development process and the tests use when the variable is not set. It protects nothing and is never read in production. */
const DEV_CALLER_KEY = "thecord-development-caller-key-not-a-secret";

const MIN_CALLER_KEY_LENGTH = 32;

/**
 * The secret that keys the hash of a caller's address. In production it has to be set (32 characters or more) and a process
 * without it throws; in development and under the tests a fixed value stands in.
 */
function callerSecret(env: Env): string {
  const set = env[CALLER_KEY_VARIABLE]?.trim();
  if (set && set.length >= MIN_CALLER_KEY_LENGTH) return set;
  if (env.NODE_ENV === "production") {
    throw new Error(`${CALLER_KEY_VARIABLE} is not set or shorter than ${MIN_CALLER_KEY_LENGTH} characters (openssl rand -base64 32)`);
  }
  return DEV_CALLER_KEY;
}

/** Stops a production process at start when the caller hash key is missing, like the other required secrets (src/instrumentation.ts). */
export function validateCallerKey(env: Env = process.env): void {
  callerSecret(env);
}

/**
 * Who is calling, for the rate limit: an HMAC-SHA-256 of the address the reverse proxy saw under a server secret
 * (CALLER_HASH_KEY), cut to 32 characters, and never the address. Without the secret anyone holding the table could try every
 * address (there are few enough) and read who signed up; with it they cannot. A key that changes makes the stored counters stop
 * matching, which costs nothing, because a counter is swept a day after its window ends. The last entry of
 * `X-Forwarded-For` is the one our own proxy added; the earlier ones are whatever the caller claimed. With no such header
 * every caller shares one key, which is only so in development.
 */
export function callerKey(headers: Headers, env: Env = process.env): string {
  const forwarded = (headers.get("x-forwarded-for") ?? "").split(",").pop()?.trim();
  const address = forwarded || headers.get("x-real-ip")?.trim() || "unknown";
  return "caller:" + createHmac("sha256", callerSecret(env)).update(address).digest("hex").slice(0, 32);
}
