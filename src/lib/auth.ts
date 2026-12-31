import { randomUUID } from "node:crypto";
import { prisma } from "./prisma";
import { holdsEmail, openAccount, sealedColumns, type Account } from "./address";
import { createClerkAuth, type AppUserStore, type DemoIdentity } from "@konrad-dahl/clerk-kit/next";
import { createNodeAuth, type NodeAuth } from "@konrad-dahl/clerk-kit/node";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { DEMO_SIGNED_OUT, isDemoAuth } from "./auth-mode";
import { langOf, pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "./terms";
import { MissingKeyError } from "./second-factor/crypto";
import { impersonationRefusal, secondFactorGate, secondFactorRefusal, secondFactorUnavailable } from "./second-factor/gate";
import { readSession, type SessionInfo } from "./second-factor/session";
import { hasFactor } from "./second-factor/store";
import { BROWSER_HEADER } from "./browser-id";
import { currentSessionId } from "./session-id";
import { isClerkUserId } from "./clerk-api";
import { syncSession } from "./session-sync";
import { Prisma } from "@prisma/client";
import { onChatOrigin, startUrl } from "./chat-origin";
import { chatSessionOf } from "./chat-session";
import { chatRequest } from "./chat-origin-server";
import { BetaClosedError, betaClosedRefusal, betaExempt, isBetaClosed, isBetaRefused } from "./beta";
import { isSuspended, suspendedRefusal, type Suspension } from "./suspension";
import { SuspendedReturnError, suspensionOfDeleted } from "./suspension-after-deletion";

/**
 * Sign-in goes through the shared Clerk kit (contract: docs/CONTRACT.md in the kit, pattern:
 * sharedIntelligence/docs/clerk-auth-pattern.md). This file is the project's side of it: the store over the
 * User table, and the demo users that previews and tests run on.
 */

/**
 * A signed-in person who has saved nothing has no row. The kit asks the store to create one at their first request, and the
 * store answers with what the row would hold, kept for that request only; saveUser writes it at the first thing the person
 * saves. That is starting to set up the second factor (getFactorUser with `save`), which every other write is behind.
 * Its id belongs to no row, so everything read by it is empty and a write that skipped saveUser fails on the foreign key.
 */
const unsaved = new WeakSet<Account>();

function unsavedUser(clerkId: string, email: string, name: string): Account {
  const id = randomUUID();
  const user: Account = {
    id,
    clerkId,
    email,
    ...sealedColumns(id, email),
    name,
    orphanedAt: null,
    securityState: null,
    termsVersion: null,
    termsAcceptedAt: null,
    avatarId: null,
    avatarType: null,
    avatarSize: null,
    suspendedAt: null,
    suspendedUntil: null,
    suspensionReason: null,
    createdAt: new Date(),
  };
  unsaved.add(user);
  return user;
}

/** The person's row, written now if they have none yet. */
async function saveUser(user: Account): Promise<Account> {
  if (!unsaved.has(user)) return user;
  const { id, clerkId, sealedEmail, emailHash, name } = user;
  try {
    // The id goes with it: the address is sealed to it
    return openAccount(await prisma.user.create({ data: { id, clerkId, sealedEmail, emailHash, name } }));
  } catch (error) {
    // Two first saves of the same person met here: the one that lost reads the winner's row
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await prisma.user.findUnique({ where: { clerkId } });
      if (winner) return openAccount(winner);
    }
    throw error;
  }
}

/**
 * An account belongs to its Clerk user id; an email address only finds a row that has no Clerk user yet. The kit, when a
 * verified address matches a row with another Clerk id and Clerk says that user is gone, calls `linkClerkId` to move the row
 * to the new user. This store never does that for a row of a Clerk user: that row is flagged orphaned (it keeps its data and
 * belongs to nobody) and the new Clerk user is a new person with a row of their own once they save something, so a recycled
 * address never inherits another person's messages, memberships or standing. The one row it still hands over is one from before Clerk (an id that is not a Clerk
 * user id and not a demo one), which its person claims once with a verified address, as they always could.
 */
export async function linkOrOrphan(user: Account, clerkId: string): Promise<Account> {
  // The closed beta (src/lib/beta.ts): an address that is not a tester's is not given an account, nor handed an old one
  if (isBetaRefused(user.email)) throw new BetaClosedError();
  const beforeClerk = !isClerkUserId(user.clerkId) && !user.clerkId.startsWith("mock-");
  if (beforeClerk) return openAccount(await prisma.user.update({ where: { id: user.id }, data: { clerkId } }));
  await prisma.user.update({ where: { id: user.id }, data: { orphanedAt: new Date() } });
  return unsavedUser(clerkId, user.email, user.email.split("@")[0]);
}

const opened = (row: Parameters<typeof openAccount>[0] | null): Account | null => row && openAccount(row);

const store: AppUserStore<Account> = {
  // Every path that would give a person an account asks here first, so this is where somebody who deleted a suspended account is
  // stopped (src/lib/suspension-after-deletion.ts)
  findByClerkId: async (clerkId) => {
    const row = await prisma.user.findUnique({ where: { clerkId } });
    if (row) return openAccount(row);
    const suspension = await suspensionOfDeleted(clerkId);
    if (suspension) throw new SuspendedReturnError(suspension);
    return null;
  },
  // Only a live row can be found by its address: an orphaned one is nobody's
  findByEmail: async (email) => opened(await prisma.user.findFirst({ where: { ...holdsEmail(email), orphanedAt: null } })),
  clerkIdOf: (user) => user.clerkId,
  linkClerkId: linkOrOrphan,
  // Writes nothing (see unsavedUser). The closed beta refuses a stranger Clerk signed in here (src/lib/beta.ts)
  create: async ({ clerkId, email, name }) => {
    if (isBetaRefused(email)) throw new BetaClosedError();
    return unsavedUser(clerkId, email, name ?? email.split("@")[0]);
  },
};

/** The store the kit maps sessions through; exported so a test can run the kit's mapping over it. */
export const userStore = store;

/**
 * AUTH_MODE=demo: the `demo_user=<name>` cookie picks one of the invented users that prisma/preview-seed.sql creates;
 * `demo_user=signed-out` shows the app to a visitor who is not signed in. It is for development and the tests only.
 */
const demoUsers: DemoIdentity<Account> = {
  async resolve(headers) {
    const match = (headers.get("cookie") ?? "").match(/(?:^|;\s*)demo_user=([a-zA-Z0-9_-]{1,32})/);
    const name = match ? match[1] : "dev";
    if (name === DEMO_SIGNED_OUT) return null;
    const email = name + "@localhost.local";
    const clerkId = "mock-" + name;
    // The header and the page resolve the user in parallel; the loser of a first-visit race reads the row the winner made.
    try {
      // An invented address is stored as it is, so the demo login needs no key
      const create = { clerkId, sealedEmail: email, name: name === "dev" ? "Dev User" : name };
      return openAccount(await prisma.user.upsert({ where: { clerkId }, update: {}, create }));
    } catch (error) {
      const existing = await prisma.user.findUnique({ where: { clerkId } });
      if (existing) return openAccount(existing);
      throw error;
    }
  },
};

/**
 * The demo users exist in development and under the tests, and in no production build: `process.env.NODE_ENV` is a constant
 * there, so the line below is `undefined`, `demoUsers` is unused and is removed from the output with the cookie it reads, and
 * the kit, given no demo users, finds none (it refuses demo mode in production without AUTH_DEMO_IN_PRODUCTION=yes in any case).
 */
const demo = process.env.NODE_ENV === "production" ? undefined : demoUsers;

export const appAuth = createClerkAuth<Account>({ store, demo });

/**
 * The same login for the routes the proxy does not run on (the upload routes, see src/proxy.ts), where Clerk's auth()
 * has no context to read. It verifies the session token from the request's own headers, with the same store, the same
 * demo users and the same rules. Made on first use, as the kit's other half is, because `next build` runs without the secrets.
 */
let outsideProxyAuth: NodeAuth<Account> | undefined;
function outsideProxy(): NodeAuth<Account> {
  return (outsideProxyAuth ??= createNodeAuth<Account>({ store, demo }));
}

/** How a route reads the session: `outsideProxy` is for a route that src/proxy.ts does not run on. */
export interface SessionOptions {
  outsideProxy?: boolean;
}

/**
 * Resolve the authenticated user for a request, or null.
 *
 * @param headers - Request headers (the demo login reads its cookie from them; outside the proxy the session token is read from them)
 * @param options - `outsideProxy` for the upload routes, which the proxy skips so that it never copies a file into memory
 */
export async function getAuthenticatedUser(headers: Headers, options: SessionOptions = {}): Promise<Account | null> {
  return (await resolveUser(headers, options)).user;
}

/**
 * Who the request is: the user, or null with `betaClosed` when the closed beta turned a signed-in person away. A person who
 * is turned away and has an account (they were a tester, and were taken off the list) is in `turnedAway`: what is in it stays
 * theirs to download and delete, and nothing else reads that field. A person whose account is suspended (src/lib/suspension.ts)
 * is no user either: `suspended` is what the pages that say why read, and `turnedAway` their account, unless they deleted it.
 */
export interface SessionState {
  user: Account | null;
  betaClosed: boolean;
  turnedAway?: Account;
  suspended?: Suspension;
}

/**
 * Like getAuthenticatedUser, and says why there is no user when the reason is the closed beta (BETA_CLOSED, src/lib/beta.ts):
 * a person Clerk signed in whose verified email is not a tester's is no user here, whether their row exists or not. The pages
 * that explain it (the start page) and every gate below read this; nothing else sees the difference.
 */
export async function getSessionState(headers: Headers, options: SessionOptions = {}): Promise<SessionState> {
  return resolveUser(headers, options);
}

/**
 * Clerk's "no such user" (404) while the person behind a session is looked up. A session token outlives its user by up to a
 * minute, so whoever just deleted their account still sends one: they are signed out, and the page they land on is shown.
 */
const isGoneAtClerk = (error: unknown): boolean =>
  error instanceof Error && (error as { clerkError?: unknown }).clerkError === true && (error as { status?: unknown }).status === 404;

async function resolveUser(headers: Headers, options: SessionOptions): Promise<SessionState> {
  let user: Account | null;
  try {
    user = await loadUser(headers, options);
  } catch (error) {
    // The store refused to make an account for a stranger: nothing was written
    if (error instanceof BetaClosedError) return { user: null, betaClosed: true };
    if (error instanceof SuspendedReturnError) return { user: null, betaClosed: false, suspended: error.suspension };
    if (isGoneAtClerk(error)) return { user: null, betaClosed: false };
    throw error;
  }
  // The row was read for this request, so a suspension counts from the next one and stops counting when its end has passed
  if (user && isSuspended(user)) return { user: null, betaClosed: false, suspended: user, turnedAway: user };
  // An account that exists (a tester's from before, or one made while the beta was open) is held to the list as well, by the
  // address Clerk last reported as verified (session-sync copies it at the first request of every session)
  if (user && isBetaRefused(user.email)) return { user: null, betaClosed: true, turnedAway: user };
  return { user, betaClosed: false };
}

/**
 * The chat origin has no Clerk (no script, no handshake, no proxy), so a request there is the chat session cookie, whose Clerk
 * session is checked through Clerk's Backend API (src/lib/chat-session.ts). The account is the one the main origin made when the
 * person signed in there: a Clerk user the app has no row for is nobody here.
 */
async function loadChatUser(headers: Headers): Promise<Account | null> {
  const identity = await chatSessionOf(headers);
  if (!identity) return null;
  const user = await store.findByClerkId(identity.clerkId);
  if (!user || user.orphanedAt) return null;
  return syncSession(user, { sessionId: identity.sessionId, browserId: headers.get(BROWSER_HEADER), userAgent: headers.get("user-agent") });
}

async function loadUser(headers: Headers, options: SessionOptions): Promise<Account | null> {
  if (!isDemoAuth && onChatOrigin(headers)) return loadChatUser(headers);
  if (options.outsideProxy) {
    const user = await outsideProxy().authenticate(headers);
    return user && !user.orphanedAt ? user : null;
  }
  const user = await appAuth.getAppUser(headers);
  // With no row there is nothing to copy onto and nowhere to log: that starts at the first request after it is saved
  if (!user || isDemoAuth || unsaved.has(user)) return user;
  // The first request of a Clerk session also reads the user from Clerk: the verified primary email is required, the address
  // and the name are copied, a new browser and a change of sign-in methods are logged (lib/session-sync.ts)
  const sessionId = await currentSessionId();
  if (!sessionId) return user.orphanedAt ? null : user;
  return syncSession(user, { sessionId, browserId: headers.get(BROWSER_HEADER), userAgent: headers.get("user-agent") });
}

/** The 403 of a person who is signed in and is no user here: suspended, or turned away by the closed beta. Null for everyone else. */
function standingRefusal({ suspended, betaClosed }: SessionState): NextResponse | null {
  if (suspended) return suspendedRefusal();
  return betaClosed ? betaClosedRefusal() : null;
}

/** What an API route gets from getAcceptedUser: the user to act for, or the answer to send. */
export type AcceptedUser =
  | { user: Account; refusal: null }
  | { user: null; refusal: NextResponse | null };

/**
 * The gates of the API. Every route that acts for a signed-in person reads the person through this and not
 * through getAuthenticatedUser. The second factor comes first (see secondFactorRefusalFor below): a session that has
 * not shown it gets 403 { error: "second_factor_required" } and no `user`. Before that comes a suspension (src/lib/suspension.ts):
 * a person whose account is suspended gets 403 { error: "account_suspended" } and no `user`, whatever else holds, and so does,
 * with { error: "beta_closed" }, a person who is not a tester while the beta is closed (BETA_CLOSED, src/lib/beta.ts); but see
 * getVerifiedUser for their own data. Then the terms: a person who has not accepted the current terms version (TERMS_VERSION) gets
 * `refusal`, a 403 { error: "terms_required" }, and no `user`. No session gives `user` null and no refusal, so
 * the route keeps its own 401. Only the routes that must stay open to a person who has not accepted call
 * getVerifiedUser (the second factor, without the terms): POST /api/user/terms (the way through the gate), GET
 * /api/user/export and DELETE /api/user/delete (the person's data stays theirs to take or erase). src/__tests__/terms-gate.test.ts
 * fails when a route under src/app/api is on neither side of that line.
 *
 * @param headers - Request headers
 * @param options - `outsideProxy` for a route the proxy does not run on (see getAuthenticatedUser)
 */
export async function getAcceptedUser(headers: Headers, options: SessionOptions = {}): Promise<AcceptedUser> {
  const state = await resolveUser(headers, options);
  const { user } = state;
  if (!user) return { user: null, refusal: standingRefusal(state) };
  const second = await secondFactorRefusalFor(user, headers, options);
  if (second) return { user: null, refusal: second };
  if (!hasAcceptedTerms(user)) {
    return { user: null, refusal: NextResponse.json({ error: "terms_required" }, { status: 403 }) };
  }
  return { user, refusal: null };
}

/**
 * For /api/chat/*, the routes that hand the chat client what each screen is made of. They read the person without the second
 * factor and the terms in front, because the answer for a person who has not passed them is a body the client draws (`kind:
 * "factorNeeded"` and `"termsNeeded"`, see lib/chat-page-data), and no screen data is read before those two are checked
 * (`loadGate`). No session gives `user` null and no refusal, so the route keeps its own 401; a person who is suspended, or whom the
 * closed beta turned away, is refused as everywhere.
 */
export async function getChatPageUser(headers: Headers, options: SessionOptions = {}): Promise<AcceptedUser> {
  const state = await resolveUser(headers, options);
  const { user } = state;
  if (!user) return { user: null, refusal: standingRefusal(state) };
  return { user, refusal: null };
}

/**
 * The second-factor gate of every route (D-0417: TheCord asks everyone, and never trusts a session that has not shown a
 * factor). Null when this Clerk session holds a proof; otherwise the 403 `{ error: "second_factor_required", step }`
 * (`step` is "enrol" for a person with no factor yet and "verify" for one whose session has not shown it), or a 503 when
 * the process has no application key to check a proof with. It comes before the terms gate: a person who has not
 * enrolled cannot reach the terms screen either.
 */
async function secondFactorRefusalFor(user: Account, headers: Headers, options: SessionOptions): Promise<NextResponse | null> {
  try {
    const { step, session } = await secondFactorGate(user, headers, options);
    if (session?.impersonated) return impersonationRefusal();
    return step === "ok" ? null : secondFactorRefusal(step);
  } catch (error) {
    if (error instanceof MissingKeyError) return secondFactorUnavailable();
    throw error;
  }
}

/**
 * For the routes a person takes their data out by: the export, the two deletions and the second factor those ask for. Neither a
 * suspension nor the closed beta stands in front of them for an account that exists, so a suspended person, and a tester who was
 * taken off the list, can still do both.
 * A stranger has no account, nor has somebody who deleted a suspended one, and is turned away here as everywhere.
 */
export interface OwnDataOptions extends SessionOptions {
  ownData?: boolean;
}

async function resolveFor(headers: Headers, options: OwnDataOptions): Promise<SessionState> {
  const state = await resolveUser(headers, options);
  return options.ownData && state.turnedAway ? { user: state.turnedAway, betaClosed: false } : state;
}

/**
 * The same as getAcceptedUser without the terms gate, for the routes that stay open to a person who has not accepted
 * (the data export and the account deletion): the session still has to hold a proof of the second factor. With `ownData`
 * those are open to a person who is suspended, or whom the closed beta turned away, as well.
 */
export async function getVerifiedUser(headers: Headers, options: OwnDataOptions = {}): Promise<AcceptedUser> {
  const state = await resolveFor(headers, options);
  const { user } = state;
  if (!user) return { user: null, refusal: standingRefusal(state) };
  const second = await secondFactorRefusalFor(user, headers, options);
  if (second) return { user: null, refusal: second };
  return { user, refusal: null };
}

/** What the routes that set up and check the factor itself get: the person and the Clerk session they act in. */
export type FactorUser =
  | { user: Account; session: SessionInfo; hasFactor: boolean; refusal: null }
  | { user: null; session: null; hasFactor: false; refusal: NextResponse | null };

/**
 * For the routes under /api/user/second-factor, which have to work for a person who has no proof yet. The person must
 * be signed in with Clerk, in a session that is not impersonated (nobody but the person themselves may set up or check
 * their factor). A person who already has a factor must hold a proof to change anything about it, unless the route is
 * the one that takes the proof (`unproven`). A person who has none is let through to set up the first one.
 * `save` is for the routes that start a set-up: they are the first thing a new person saves, so their row is written here.
 * `ownData` is for the routes that set up and show a factor: a person who is suspended, or whom the closed beta turned away, needs
 * one to download or delete their data.
 */
export async function getFactorUser(headers: Headers, options: OwnDataOptions & { unproven?: boolean; save?: boolean } = {}): Promise<FactorUser> {
  const none = (refusal: NextResponse | null): FactorUser => ({ user: null, session: null, hasFactor: false, refusal });
  const state = await resolveFor(headers, options);
  const { user } = state;
  if (!user) return none(standingRefusal(state));
  try {
    const session = await readSession(headers, { outsideProxy: options.outsideProxy, demo: isDemoLogin(), demoUserId: user.clerkId });
    if (session.impersonated) return none(impersonationRefusal());
    if (!session.sessionId) return none(NextResponse.json({ error: "second_factor_required", step: "verify" }, { status: 403 }));
    const had = await hasFactor(user.id);
    if (had && !options.unproven) {
      const { step } = await secondFactorGate(user, headers, options);
      if (step !== "ok") return none(secondFactorRefusal(step));
    }
    return { user: options.save ? await saveUser(user) : user, session, hasFactor: had, refusal: null };
  } catch (error) {
    if (error instanceof MissingKeyError) return none(secondFactorUnavailable());
    throw error;
  }
}

const isDemoLogin = (): boolean => process.env.NEXT_PUBLIC_AUTH_MODE === "demo";

/**
 * Send a visitor who is not signed in to Clerk's sign-in, and bring them back to `returnBackUrl` afterwards.
 * The kit has no Next.js sign-in redirect of its own, so this is the one place the pages reach Clerk's server API.
 * Never returns: Clerk throws the redirect.
 */
export async function redirectToSignIn(returnBackUrl: string): Promise<never> {
  // The demo login has no Clerk to send anyone to: a visitor who chose "signed out" goes to the start page, which offers the demo sign-in.
  if (isDemoAuth) redirect(pathTo(langOf(returnBackUrl), "home"));
  // The chat origin has no Clerk to ask or to send anyone to: the visitor goes through the main origin, which signs them in and
  // hands the browser a ticket (/chat-start, /chat-enter, /chat-session). This comes before the closed-beta check: the start
  // page is on the main origin, and a chat visitor sent there is sent back to the chat origin by the signed-in start page, which
  // is a loop that never reaches /chat-start. The closed beta still applies on the main origin, where /chat-enter asks it.
  const chat = await chatRequest();
  if (chat) redirect(startUrl(chat, returnBackUrl));
  // While the beta is closed the start page holds the only way into Clerk, a small link for the testers
  if (isBetaClosed() && !betaExempt()) redirect(pathTo(langOf(returnBackUrl), "home"));
  const session = await auth();
  // A Clerk session with no app user is a refused sign-in. Clerk's sign-in would send the person straight back here,
  // in a loop, so they go to the home page, which says what happened and offers a sign-out.
  if (session.userId) redirect(pathTo(langOf(returnBackUrl), "home"));
  return session.redirectToSignIn({ returnBackUrl }) as never;
}

/** True when Clerk has a session but the app found no user for it (a refused sign-in). Always false in demo mode. */
export async function isRefusedSignIn(user: Account | null): Promise<boolean> {
  if (user || isDemoAuth) return false;
  return Boolean((await auth()).userId);
}

/**
 * Check if user is a member of a specific server
 */
export async function isServerMember(userId: string, serverId: string): Promise<boolean> {
  const member = await prisma.member.findFirst({
    where: { userId, serverId },
  });
  return member !== null;
}
