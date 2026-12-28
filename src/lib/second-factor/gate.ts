import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { secondFactorExempt } from "./config";
import { MissingKeyError } from "./crypto";
import { cookieOptions, isFresh, needsRenewal, readProof, signProof, type Proof } from "./proof";
import { readSession, type SessionInfo } from "./session";
import { hasFactor } from "./store";

/**
 * Where a signed-in person stands with TheCord's second factor:
 *  - "enrol": they have no factor yet, so the only thing they can do is set one up;
 *  - "verify": they have one, and this Clerk session has not shown it (or its proof has run out);
 *  - "ok": this session holds a valid proof.
 * The demo login of a development process is "ok" without a proof, and nothing else is (see secondFactorExempt).
 */
export type Step = "ok" | "enrol" | "verify";

export interface GateOptions {
  /** For a route the proxy does not run on (the uploads): the session is read from the request's own token. */
  outsideProxy?: boolean;
  /** A server component cannot write a cookie; a route handler can, and renews the proof when it uses it. Default true. */
  renew?: boolean;
  now?: number;
}

export interface GateResult {
  step: Step;
  session: SessionInfo | null;
  proof: Proof | null;
}

type Person = { id: string; clerkId: string };

const demoLogin = (): boolean => process.env.NEXT_PUBLIC_AUTH_MODE === "demo";

async function writeCookie(value: string): Promise<boolean> {
  try {
    // The name is written out so that src/__tests__/storage.test.ts, which lists every cookie, can see it.
    (await cookies()).set("thecord_2fa", value, cookieOptions());
    return true;
  } catch {
    // A page render: the proof is renewed by the next call to a route.
    return false;
  }
}

/** Gives this session a proof as of now (the person just showed a factor). */
export async function grantProof(person: Person, session: SessionInfo, now = Date.now()): Promise<void> {
  if (!session.sessionId) return;
  await writeCookie(signProof({ userId: person.id, sessionId: session.sessionId, verifiedAt: now, renewedAt: now }));
}

export async function secondFactorGate(person: Person, headers: Headers, options: GateOptions = {}): Promise<GateResult> {
  if (secondFactorExempt()) return { step: "ok", session: null, proof: null };
  const now = options.now ?? Date.now();
  const session = await readSession(headers, { outsideProxy: options.outsideProxy, demo: demoLogin(), demoUserId: person.clerkId });
  // An impersonated session (an `act` claim) can never hold a proof: it is refused whatever the person has set up.
  if (session.impersonated) return { step: "verify", session, proof: null };
  if (!(await hasFactor(person.id))) return { step: "enrol", session, proof: null };
  // A session with no id has nothing to bind a proof to
  if (!session.sessionId) return { step: "verify", session, proof: null };
  const proof = readProof(headers, person.id, session.sessionId, now);
  if (!proof) return { step: "verify", session, proof: null };
  if (options.renew !== false && needsRenewal(proof, now)) await writeCookie(signProof({ ...proof, renewedAt: now }));
  return { step: "ok", session, proof };
}

/** The 403 a request gets when its session has not shown the second factor. `step` tells the client which screen to show. */
export const secondFactorRefusal = (step: Exclude<Step, "ok">): NextResponse => NextResponse.json({ error: "second_factor_required", step }, { status: 403 });

/** The 403 for a session whose token carries an `act` claim: nobody but the person may use TheCord as them. */
export const impersonationRefusal = (): NextResponse => NextResponse.json({ error: "impersonation_refused" }, { status: 403 });

/** The 503 for a process that has no application key: the factor cannot be checked, so nothing is let through. */
export const secondFactorUnavailable = (): NextResponse => NextResponse.json({ error: "second_factor_unavailable" }, { status: 503 });

export { MissingKeyError };

/**
 * The rule of the destructive routes and of the data export: refused unless the session holds a proof younger than ten minutes, and always
 * refused for a session whose token carries an `act` claim (Clerk's impersonation). Returns the answer to send, or null
 * when the route may go on. A stale proof is 403 `reverification_required`, which the client answers with its prompt and a retry.
 */
export async function requireFreshProof(person: Person, headers: Headers, options: GateOptions = {}): Promise<NextResponse | null> {
  if (secondFactorExempt()) return null;
  const now = options.now ?? Date.now();
  try {
    const session = await readSession(headers, { outsideProxy: options.outsideProxy, demo: demoLogin(), demoUserId: person.clerkId });
    if (session.impersonated) return impersonationRefusal();
    const proof = session.sessionId ? readProof(headers, person.id, session.sessionId, now) : null;
    if (!proof || !isFresh(proof, now)) return NextResponse.json({ error: "reverification_required" }, { status: 403 });
    return null;
  } catch (error) {
    if (error instanceof MissingKeyError) return secondFactorUnavailable();
    throw error;
  }
}
