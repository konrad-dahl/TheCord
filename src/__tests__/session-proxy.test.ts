// @vitest-environment node
// What the proxy is told about the session: Clerk's own reading of the request (a valid token, issued for this app), or the
// demo_user cookie in demo mode. The handler gets `signedIn` and nothing else of it.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clerk = vi.hoisted(() => ({ auth: { userId: null as string | null, sessionClaims: {} as Record<string, unknown> }, runs: 0 }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
  // Clerk's middleware hands the handler an auth function that answers from the request it already checked
  clerkMiddleware: (handler: (auth: () => Promise<unknown>, request: NextRequest, event: unknown) => unknown) => (request: NextRequest, event: unknown) => {
    clerk.runs += 1;
    return handler(async () => clerk.auth, request, event);
  },
}));

import { createSessionProxy } from "@/lib/session-proxy";

const KEY = `pk_test_${btoa("clerk.example.accounts.dev$")}`;
const CLERK_ENV = { AUTH_MODE: "clerk", CLERK_PUBLISHABLE_KEY: KEY, AUTH_ALLOWED_ORIGINS: "https://thecord.example.se" };
const DEMO_ENV = { AUTH_MODE: "demo", NODE_ENV: "test" };
const event = {} as never;

async function signedInFor(env: Record<string, string>, request = new NextRequest("http://localhost:3000/")): Promise<boolean> {
  let seen: boolean | null = null;
  const proxy = createSessionProxy(env).withMiddleware((_request, _event, session) => {
    seen = session.signedIn;
  });
  await proxy(request, event);
  return seen as unknown as boolean;
}

beforeEach(() => {
  clerk.auth = { userId: null, sessionClaims: {} };
  clerk.runs = 0;
});

describe("the session the proxy reads from Clerk", () => {
  it("is signed out for a request with no session", async () => {
    expect(await signedInFor(CLERK_ENV)).toBe(false);
  });

  it("is signed in for a valid session issued for this app", async () => {
    clerk.auth = { userId: "user_1", sessionClaims: { azp: "https://thecord.example.se" } };
    expect(await signedInFor(CLERK_ENV)).toBe(true);
  });

  it("is signed out for a session another project of the shared Clerk instance issued, which the app refuses at sign-in", async () => {
    clerk.auth = { userId: "user_1", sessionClaims: { azp: "https://dial-in.example.se" } };
    expect(await signedInFor(CLERK_ENV)).toBe(false);
  });

  it("runs Clerk's own proxy and hands the answer of the handler back", async () => {
    const answer = new Response("ok");
    const proxy = createSessionProxy(CLERK_ENV).withMiddleware(() => answer);
    expect(await proxy(new NextRequest("http://localhost:3000/"), event)).toBe(answer);
    expect(clerk.runs).toBe(1);
  });
});

describe("the session of the demo login", () => {
  it("calls no Clerk, and is signed in for a demo user or no cookie, signed out for the signed-out value", async () => {
    const withCookie = (value?: string) => new NextRequest("http://localhost:3000/", { headers: value ? { cookie: `demo_user=${value}` } : {} });
    expect(await signedInFor(DEMO_ENV, withCookie("alice"))).toBe(true);
    expect(await signedInFor(DEMO_ENV, withCookie())).toBe(true);
    expect(await signedInFor(DEMO_ENV, withCookie("signed-out"))).toBe(false);
    expect(clerk.runs).toBe(0);
  });
});
