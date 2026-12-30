// @vitest-environment node
// What getSessionState says to the pages and getAcceptedUser to the routes while the beta is closed, for the three kinds of
// stranger: one the store refused to make an account for, one whose account already exists, and one the demo login gives.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BetaClosedError } from "@/lib/beta";

const kit = vi.hoisted(() => ({ result: null as unknown, throws: null as unknown }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  createClerkAuth: () => ({
    getAppUser: async () => {
      if (kit.throws) throw kit.throws;
      return kit.result;
    },
  }),
}));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => ({ authenticate: async () => kit.result }) }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_1", sessionId: null, sessionClaims: {} }) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }) }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { getAcceptedUser, getAuthenticatedUser, getSessionState, getVerifiedUser, redirectToSignIn } from "@/lib/auth";

const row = (email: string) => ({ id: "u1", clerkId: "user_1", email, name: "A", orphanedAt: null, termsVersion: null, termsAcceptedAt: null });
const headers = new Headers();

beforeEach(() => {
  kit.result = null;
  kit.throws = null;
  vi.unstubAllEnvs();
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("BETA_CLOSED", "true");
  vi.stubEnv("TESTER_EMAILS", "anna@example.se");
  vi.stubEnv("TESTER_DOMAINS", "");
});

describe("a stranger the store refused", () => {
  beforeEach(() => {
    kit.throws = new BetaClosedError();
  });

  it("is no user, with the reason", async () => {
    expect(await getSessionState(headers)).toEqual({ user: null, betaClosed: true });
    expect(await getAuthenticatedUser(headers)).toBeNull();
  });

  it("is 403 beta_closed on a route, through either gate", async () => {
    for (const gate of [getAcceptedUser, getVerifiedUser]) {
      const { user, refusal } = await gate(headers);
      expect(user).toBeNull();
      expect(refusal?.status).toBe(403);
      expect(await refusal?.json()).toEqual({ error: "beta_closed" });
    }
  });

  it("is not hidden by any other failure: an error that is not the beta's is still thrown", async () => {
    kit.throws = new Error("database down");
    await expect(getSessionState(headers)).rejects.toThrow("database down");
  });
});

describe("a stranger who has an account already", () => {
  it("is turned away by the address on it, and a tester is not", async () => {
    kit.result = row("stranger@example.test");
    expect(await getSessionState(headers)).toEqual({ user: null, betaClosed: true, turnedAway: row("stranger@example.test") });
    expect(await getAuthenticatedUser(headers)).toBeNull();
    kit.result = row("ANNA@example.se");
    expect(await getSessionState(headers)).toMatchObject({ betaClosed: false, user: { id: "u1" } });
  });

  it("is turned away on a route outside the proxy as well", async () => {
    kit.result = row("stranger@example.test");
    expect(await getSessionState(headers, { outsideProxy: true })).toMatchObject({ user: null, betaClosed: true });
  });
});

describe("no session at all, and the beta open", () => {
  it("is no user and not a refusal", async () => {
    expect(await getSessionState(headers)).toEqual({ user: null, betaClosed: false });
    expect(await getAcceptedUser(headers)).toEqual({ user: null, refusal: null });
  });

  it("gives the user to a stranger once BETA_CLOSED is off", async () => {
    vi.stubEnv("BETA_CLOSED", "false");
    kit.result = row("stranger@example.test");
    expect(await getSessionState(headers)).toMatchObject({ betaClosed: false, user: { id: "u1" } });
  });

  it("sends a visitor to the start page and not to Clerk while the beta is closed", async () => {
    await expect(redirectToSignIn("/en/servers")).rejects.toThrow("redirect:/en");
    await expect(redirectToSignIn("/servrar")).rejects.toThrow(/redirect:\/$/);
  });
});
