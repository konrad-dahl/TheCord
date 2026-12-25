import { Prisma, type SecurityEventKind, type User } from "@prisma/client";
import { prisma } from "./prisma";
import { clerkApi, isClerkUserId, type ClerkUserState } from "./clerk-api";
import { hashBrowserId } from "./browser-id";
import { AT_CLERK, browserLabel, recordSecurityEvent } from "./security-events";
import type { RequestOrigin } from "./security-mail";

/**
 * What the app does the first time it sees a Clerk session, which is what "at sign-in" means here (the kit that maps a
 * session to an account asks Clerk nothing for an account it already knows). One answer from Clerk's Backend API about the
 * user is used for four things:
 *
 *  1. A verified primary email is required. The account is the person's Clerk user id, and the address is only what Clerk
 *     says it is now; a session whose user has no primary address, or whose address is not verified, gets no account.
 *  2. User.email and User.name are copied from Clerk when they changed there.
 *  3. A sign-in from a browser the account has not been seen in is logged (the browser is the cookie the proxy sets, kept as
 *     a hash).
 *  4. A second factor, a passkey or the backup codes that Clerk holds and that differ from what the last sign-in saw are logged
 *     (`recordSecurityChanges`), and what is seen now is kept for the next time. They are Clerk's own and are marked so in the
 *     log (AT_CLERK): TheCord's own second step lives in its own tables, its routes write their events themselves
 *     (lib/second-factor/events.ts), and Clerk's lists do not move when it changes, so no change is reported by both.
 *
 * Clerk being unreachable never blocks anyone and never writes: the answer is simply tried again after 30 seconds.
 */

/** A session the app has seen is not looked at again for this long (a long session is read again, so a changed name is picked up). */
const SEEN_FOR_MS = 6 * 60 * 60 * 1000;
/** A session that was refused, or that Clerk could not answer for, is looked at again after this. */
const RETRY_AFTER_MS = 30 * 1000;
const MAX_REMEMBERED = 2000;

/** What the sync needs to know of the request. */
export interface SessionContext {
  sessionId: string;
  /** The id in the browser's own cookie, as the proxy forwarded it; null when there is none. */
  browserId: string | null;
  userAgent: string | null;
  /** The country and city Cloudflare put on the request (requestPlace), for the mail about a new device; null when unknown. */
  place?: string | null;
}

/** What was found of a session: whether it may have an account, and the row as it is after the copy (for the call that looked). */
interface Verdict {
  allowed: boolean;
  row: User;
  until: number;
}

const globalForSync = globalThis as unknown as { thecordSeenSessions?: Map<string, Promise<Verdict>> };
const seen: Map<string, Promise<Verdict>> = (globalForSync.thecordSeenSessions ??= new Map());

/** Forget every session seen: for tests. */
export function resetSessionSync(): void {
  seen.clear();
}

/** What the last sign-in saw of the sign-in methods. */
interface SecurityState {
  secondFactor: boolean;
  backupCodes: boolean;
  passkeys: string[] | null;
}

function readState(value: Prisma.JsonValue | null | undefined): SecurityState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const state = value as Record<string, unknown>;
  if (typeof state.secondFactor !== "boolean" || typeof state.backupCodes !== "boolean") return null;
  const passkeys = Array.isArray(state.passkeys) ? state.passkeys.filter((id): id is string => typeof id === "string") : null;
  return { secondFactor: state.secondFactor, backupCodes: state.backupCodes, passkeys };
}

/**
 * Compares what Clerk says of the person's sign-in methods (its own, not TheCord's second step) with what was seen last, logs
 * each difference and keeps what is seen now. The first look (nothing kept yet) only keeps. A passkey list Clerk does not give is neither compared nor kept
 * over one that was. Returns the events it wrote, in the order it wrote them, for the tests.
 */
export async function recordSecurityChanges(
  user: Pick<User, "id" | "securityState">,
  clerk: ClerkUserState,
  origin: RequestOrigin = { device: null, place: null },
): Promise<string[]> {
  const before = readState(user.securityState);
  const now: SecurityState = {
    secondFactor: clerk.secondFactor,
    backupCodes: clerk.backupCodes,
    passkeys: clerk.passkeys ?? before?.passkeys ?? null,
  };
  const written: string[] = [];
  const write = async (kind: SecurityEventKind) => {
    written.push(kind);
    await recordSecurityEvent(user.id, kind, { ...origin, detail: AT_CLERK, atClerk: true });
  };
  if (before) {
    if (!before.secondFactor && now.secondFactor) await write("SECOND_FACTOR_ADDED");
    if (before.secondFactor && !now.secondFactor) await write("SECOND_FACTOR_REMOVED");
    // Clerk gives no marker for backup codes made again while they were already on, so the codes being made is what is seen
    if (!before.backupCodes && now.backupCodes) await write("BACKUP_CODES_REGENERATED");
    if (clerk.passkeys && before.passkeys) {
      const had = new Set(before.passkeys);
      const has = new Set(clerk.passkeys);
      for (const id of clerk.passkeys) if (!had.has(id)) await write("PASSKEY_ADDED");
      for (const id of before.passkeys) if (!has.has(id)) await write("PASSKEY_REMOVED");
    }
  }
  const changed = !before || JSON.stringify(before) !== JSON.stringify(now);
  if (changed) {
    await prisma.user.update({ where: { id: user.id }, data: { securityState: now as unknown as Prisma.InputJsonValue } }).catch((error) => {
      console.error("security state not kept:", error);
    });
  }
  return written;
}

/** Copies the address and the name from Clerk onto the row when they changed there. Returns the row as it is now. */
async function copyProfile(user: User, clerk: ClerkUserState): Promise<User> {
  const data: Prisma.UserUpdateInput = {};
  if (clerk.email && clerk.email !== user.email) data.email = clerk.email;
  if (clerk.name && clerk.name !== user.name) data.name = clerk.name;
  if (Object.keys(data).length === 0) return user;
  try {
    return await prisma.user.update({ where: { id: user.id }, data });
  } catch (error) {
    // The address is a live row's already (that person changed theirs at Clerk and has not signed in since): the name goes
    // on its own, the address waits for the next sign-in
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && data.email) {
      console.warn("email not copied from Clerk: another live account holds it");
      delete data.email;
      return Object.keys(data).length ? prisma.user.update({ where: { id: user.id }, data }) : user;
    }
    throw error;
  }
}

/** Logs the sign-in when this browser has never been seen in this account. */
async function noteBrowser(user: User, context: SessionContext): Promise<void> {
  if (!context.browserId) return;
  const browserHash = hashBrowserId(context.browserId);
  const known = await prisma.securityEvent.findFirst({ where: { userId: user.id, browserHash }, select: { id: true } });
  if (known) return;
  const device = browserLabel(context.userAgent);
  // An account whose sign-in methods have not been read yet is new: its first browser is logged and is not mailed
  await recordSecurityEvent(user.id, "SIGN_IN_NEW_BROWSER", {
    detail: device,
    browserHash,
    device,
    place: context.place ?? null,
    mail: user.securityState != null,
  });
}

async function look(user: User, context: SessionContext): Promise<Verdict> {
  const answer = await clerkApi().getUser(user.clerkId);
  const retry = Date.now() + RETRY_AFTER_MS;
  if (answer.status === "unavailable") return { allowed: true, row: user, until: retry };
  // The Clerk user is gone: nothing signs in as it, and the row is nobody's until a new Clerk user of the same address is
  // given one of their own (src/lib/auth.ts)
  if (answer.status === "gone" || answer.user.banned) return { allowed: false, row: user, until: retry };
  const clerk = answer.user;
  if (!clerk.email || !clerk.emailVerified) {
    console.warn("[session-sync] refused: the primary email is missing or not verified");
    return { allowed: false, row: user, until: retry };
  }
  const row = await copyProfile(user, clerk);
  await noteBrowser(row, context);
  await recordSecurityChanges(row, clerk, { device: browserLabel(context.userAgent), place: context.place ?? null });
  return { allowed: true, row, until: Date.now() + SEEN_FOR_MS };
}

/**
 * The account for a session, after the checks above; null when the session must not have one. The first call for a session
 * asks Clerk, the later ones (and those that overlap it) read what it found. An account that belongs to no Clerk user
 * (`mock-` demo users, a row from before Clerk) is not looked up at Clerk and passes unchanged.
 */
export async function syncSession(user: User, context: SessionContext): Promise<User | null> {
  if (user.orphanedAt) return null;
  if (!isClerkUserId(user.clerkId)) return user;
  const key = `${user.clerkId}\n${context.sessionId}`;
  const remembered = seen.get(key);
  if (remembered) {
    const verdict = await remembered;
    // The row of this call is the fresh one (a terms acceptance made since is on it); the verdict only says yes or no
    if (verdict.until > Date.now()) return verdict.allowed ? user : null;
    if (seen.get(key) === remembered) seen.delete(key);
  }
  const pending = look(user, context).catch((error): Verdict => {
    // The database failed: the sign-in goes on and the next request looks again
    console.error("session sync failed:", error);
    return { allowed: true, row: user, until: Date.now() + RETRY_AFTER_MS };
  });
  if (seen.size >= MAX_REMEMBERED) {
    const now = Date.now();
    for (const [k, value] of seen) void value.then((verdict) => verdict.until <= now && seen.get(k) === value && seen.delete(k));
    if (seen.size >= MAX_REMEMBERED) seen.delete(seen.keys().next().value as string);
  }
  seen.set(key, pending);
  const verdict = await pending;
  return verdict.allowed ? verdict.row : null;
}
