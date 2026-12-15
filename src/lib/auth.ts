import { prisma } from "./prisma";
import type { User } from "@prisma/client";
import { createClerkAuth, type AppUserStore, type DemoIdentity } from "@konrad-dahl/clerk-kit/next";
import { createNodeAuth, type NodeAuth } from "@konrad-dahl/clerk-kit/node";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { DEMO_SIGNED_OUT, isDemoAuth } from "./auth-mode";
import { langOf, pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "./terms";

/**
 * Sign-in goes through the shared Clerk kit (contract: docs/CONTRACT.md in the kit, pattern:
 * sharedIntelligence/docs/clerk-auth-pattern.md). This file is the project's side of it: the store over the
 * User table, and the demo users that previews and tests run on.
 */

const store: AppUserStore<User> = {
  findByClerkId: (clerkId) => prisma.user.findUnique({ where: { clerkId } }),
  findByEmail: (email) => prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } }),
  clerkIdOf: (user) => user.clerkId,
  linkClerkId: (user, clerkId) => prisma.user.update({ where: { id: user.id }, data: { clerkId } }),
  create: ({ clerkId, email, name }) =>
    prisma.user.create({ data: { clerkId, email, name: name ?? email.split("@")[0] } }),
};

/**
 * AUTH_MODE=demo: the `demo_user=<name>` cookie picks one of the invented users that prisma/preview-seed.sql creates;
 * `demo_user=signed-out` shows the app to a visitor who is not signed in. It is for development and the tests only.
 */
const demoUsers: DemoIdentity<User> = {
  async resolve(headers) {
    const match = (headers.get("cookie") ?? "").match(/(?:^|;\s*)demo_user=([a-zA-Z0-9_-]{1,32})/);
    const name = match ? match[1] : "dev";
    if (name === DEMO_SIGNED_OUT) return null;
    const email = name + "@localhost.local";
    // The header and the page resolve the user in parallel; the loser of a first-visit race reads the row the winner made.
    try {
      return await prisma.user.upsert({
        where: { email },
        update: {},
        create: { clerkId: "mock-" + name, email, name: name === "dev" ? "Dev User" : name },
      });
    } catch (error) {
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) return existing;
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

export const appAuth = createClerkAuth<User>({ store, demo });

/**
 * The same login for the routes the proxy does not run on (the upload routes, see src/proxy.ts), where Clerk's auth()
 * has no context to read. It verifies the session token from the request's own headers, with the same store, the same
 * demo users and the same rules. Made on first use, as the kit's other half is, because `next build` runs without the secrets.
 */
let outsideProxyAuth: NodeAuth<User> | undefined;
function outsideProxy(): NodeAuth<User> {
  return (outsideProxyAuth ??= createNodeAuth<User>({ store, demo }));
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
export function getAuthenticatedUser(headers: Headers, options: SessionOptions = {}): Promise<User | null> {
  return options.outsideProxy ? outsideProxy().authenticate(headers) : appAuth.getAppUser(headers);
}

/** What an API route gets from getAcceptedUser: the user to act for, or the answer to send. */
export type AcceptedUser =
  | { user: User; refusal: null }
  | { user: null; refusal: NextResponse | null };

/**
 * The terms gate for the API. Every route that acts for a signed-in person reads the person through this and not
 * through getAuthenticatedUser: a person who has not accepted the current terms version (TERMS_VERSION) gets
 * `refusal`, a 403 { error: "terms_required" }, and no `user`. No session gives `user` null and no refusal, so
 * the route keeps its own 401. Only the routes that must stay open to a person who has not accepted call
 * getAuthenticatedUser directly: POST /api/user/terms (the way through the gate), GET /api/user/export and
 * DELETE /api/user/delete (the person's data stays theirs to take or erase). src/__tests__/terms-gate.test.ts
 * fails when a route under src/app/api is on neither side of that line.
 *
 * @param headers - Request headers
 * @param options - `outsideProxy` for a route the proxy does not run on (see getAuthenticatedUser)
 */
export async function getAcceptedUser(headers: Headers, options: SessionOptions = {}): Promise<AcceptedUser> {
  const user = await getAuthenticatedUser(headers, options);
  if (!user) return { user: null, refusal: null };
  if (!hasAcceptedTerms(user)) {
    return { user: null, refusal: NextResponse.json({ error: "terms_required" }, { status: 403 }) };
  }
  return { user, refusal: null };
}

/**
 * Send a visitor who is not signed in to Clerk's sign-in, and bring them back to `returnBackUrl` afterwards.
 * The kit has no Next.js sign-in redirect of its own, so this is the one place the pages reach Clerk's server API.
 * Never returns: Clerk throws the redirect.
 */
export async function redirectToSignIn(returnBackUrl: string): Promise<never> {
  // The demo login has no Clerk to send anyone to: a visitor who chose "signed out" goes to the start page, which offers the demo sign-in.
  if (isDemoAuth) redirect(pathTo(langOf(returnBackUrl), "home"));
  const session = await auth();
  // A Clerk session with no app user is a refused sign-in. Clerk's sign-in would send the person straight back here,
  // in a loop, so they go to the home page, which says what happened and offers a sign-out.
  if (session.userId) redirect(pathTo(langOf(returnBackUrl), "home"));
  return session.redirectToSignIn({ returnBackUrl }) as never;
}

/** True when Clerk has a session but the app found no user for it (a refused sign-in). Always false in demo mode. */
export async function isRefusedSignIn(user: User | null): Promise<boolean> {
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
