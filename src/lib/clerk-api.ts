/**
 * What the app asks Clerk's Backend API, and nothing else: it reads one user and one session, and ends one session when a
 * person deletes their data here (revokeClerkSession). It is the one place the app reaches that API besides the kit (which asks whether a user exists, and deletes one). The calls use the secret key of the
 * one shared instance; no Clerk setting is read or changed and no webhook is involved.
 *
 * Everything that needs an answer from Clerk goes through `clerkApi()`, so a test swaps in a fake with `setClerkApi` and no
 * test reaches the network. A call that cannot be answered (Clerk unreachable, an unexpected status) is `unavailable`: the
 * caller keeps what it had and asks again at the next check, it never takes the silence for a yes or a no.
 */

/** A Clerk user id looks like user_…; the demo users (mock-…) and the rows from before Clerk do not. */
export function isClerkUserId(id: string): boolean {
  return id.startsWith("user_");
}

/** What the app reads of a Clerk user. */
export interface ClerkUserState {
  id: string;
  banned: boolean;
  /** The primary email address and whether Clerk has verified it; null when the user has no primary address. */
  email: string | null;
  emailVerified: boolean;
  /** First name, or the user name when there is none; null for neither. */
  name: string | null;
  /** A second factor is on (an authenticator app or a phone code). */
  secondFactor: boolean;
  backupCodes: boolean;
  /** The ids of the passkeys; null when Clerk's answer does not list them, so a change cannot be told. */
  passkeys: string[] | null;
}

export type ClerkUserAnswer = { status: "found"; user: ClerkUserState } | { status: "gone" } | { status: "unavailable" };
export type ClerkSessionAnswer = { status: "active" } | { status: "ended" } | { status: "unavailable" };

export interface ClerkApi {
  getUser(clerkId: string): Promise<ClerkUserAnswer>;
  getSession(sessionId: string): Promise<ClerkSessionAnswer>;
}

interface UserJson {
  id?: unknown;
  banned?: unknown;
  first_name?: unknown;
  username?: unknown;
  primary_email_address_id?: unknown;
  email_addresses?: unknown;
  two_factor_enabled?: unknown;
  totp_enabled?: unknown;
  backup_code_enabled?: unknown;
  passkeys?: unknown;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/** Reads the answer of GET /v1/users/<id>. Exported for the tests. */
export function parseClerkUser(json: UserJson): ClerkUserState {
  const addresses = Array.isArray(json.email_addresses) ? (json.email_addresses as Array<Record<string, unknown>>) : [];
  const primary = addresses.find((entry) => entry && entry.id === json.primary_email_address_id);
  const verification = primary?.verification as { status?: unknown } | undefined;
  const passkeys = Array.isArray(json.passkeys)
    ? (json.passkeys as Array<{ id?: unknown }>).map((passkey) => text(passkey?.id)).filter((id): id is string => id !== null)
    : null;
  return {
    id: String(json.id ?? ""),
    banned: json.banned === true,
    email: text(primary?.email_address),
    emailVerified: verification?.status === "verified",
    name: text(json.first_name) ?? text(json.username),
    secondFactor: json.two_factor_enabled === true || json.totp_enabled === true,
    backupCodes: json.backup_code_enabled === true,
    passkeys,
  };
}

const BASE = "https://api.clerk.com/v1";
const TIMEOUT_MS = 5_000;

/** Clerk's Backend API over fetch, with the secret key. Without the key every answer is `unavailable`. */
export function createClerkApi(options: { secretKey?: string; fetch?: typeof fetch } = {}): ClerkApi {
  const send = options.fetch ?? fetch;
  async function get(path: string): Promise<{ status: number; json: unknown } | null> {
    const secretKey = options.secretKey ?? process.env.CLERK_SECRET_KEY;
    if (!secretKey) return null;
    try {
      const response = await send(`${BASE}${path}`, {
        headers: { Authorization: `Bearer ${secretKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
      const json = response.status === 200 ? await response.json().catch(() => null) : null;
      return { status: response.status, json };
    } catch {
      return null;
    }
  }
  return {
    async getUser(clerkId) {
      const answer = await get(`/users/${encodeURIComponent(clerkId)}`);
      if (!answer) return { status: "unavailable" };
      if (answer.status === 404) return { status: "gone" };
      if (answer.status !== 200 || typeof answer.json !== "object" || answer.json === null) return { status: "unavailable" };
      return { status: "found", user: parseClerkUser(answer.json as UserJson) };
    },
    async getSession(sessionId) {
      const answer = await get(`/sessions/${encodeURIComponent(sessionId)}`);
      if (!answer) return { status: "unavailable" };
      if (answer.status === 404) return { status: "ended" };
      const status = (answer.json as { status?: unknown } | null)?.status;
      if (answer.status !== 200 || typeof status !== "string") return { status: "unavailable" };
      // Only an active session keeps a stream open; ended, revoked, removed, expired, abandoned and replaced do not, and a
      // session that is still waiting for a step (pending) is not signed in yet
      return { status: status === "active" ? "active" : "ended" };
    },
  };
}

/**
 * Ends one Clerk session, which signs that browser out. The user stays. False when Clerk did not say it was done, a
 * missing key included.
 */
export async function revokeClerkSession(sessionId: string, options: { secretKey?: string; fetch?: typeof fetch } = {}): Promise<boolean> {
  const secretKey = options.secretKey ?? process.env.CLERK_SECRET_KEY;
  if (!secretKey) return false;
  try {
    const response = await (options.fetch ?? fetch)(`${BASE}/sessions/${encodeURIComponent(sessionId)}/revoke`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secretKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    return response.ok;
  } catch {
    return false;
  }
}

let current: ClerkApi | undefined;

/** The Clerk client in use: the real one, made on first use because `next build` runs without the secret. */
export function clerkApi(): ClerkApi {
  return (current ??= createClerkApi());
}

/** Replaces the client (a test's fake); with no argument the real one comes back. */
export function setClerkApi(api?: ClerkApi): void {
  current = api;
}
