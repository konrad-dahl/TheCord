import { prisma } from "./prisma";
import type { User } from "@prisma/client";
import { createClerkAuth, type AppUserStore, type DemoIdentity } from "@konrad-dahl/clerk-kit/next";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { DEMO_SIGNED_OUT, isDemoAuth } from "./auth-mode";
import { langOf, pathTo } from "@/site/routes";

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
 * `demo_user=signed-out` shows the app to a visitor who is not signed in.
 */
const demo: DemoIdentity<User> = {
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

export const appAuth = createClerkAuth<User>({ store, demo });

/**
 * Resolve the authenticated user for a request, or null.
 *
 * @param headers - Request headers (the demo login reads its cookie from them)
 */
export function getAuthenticatedUser(headers: Headers): Promise<User | null> {
  return appAuth.getAppUser(headers);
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
