// @vitest-environment node
// On the chat origin nothing of Clerk's runs: the person is the chat cookie (checked against Clerk's Backend API), for the pages,
// the API, the second factor and the upload routes alike, and a Clerk call there would be a failure.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  clerkCalls: 0,
  rows: new Map<string, { id: string; clerkId: string; sealedEmail: string; orphanedAt: Date | null }>(),
  headers: new Headers(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => {
    world.clerkCalls += 1;
    throw new Error("Clerk has no context on the chat origin");
  },
  clerkMiddleware: () => () => {
    world.clerkCalls += 1;
    return undefined;
  },
}));
// The kit's own reading of a session is Clerk's: any use of it on the chat origin is counted
vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  createClerkAuth: () => ({
    getAppUser: async () => {
      world.clerkCalls += 1;
      return null;
    },
  }),
  deleteClerkUser: vi.fn(),
}));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({
  createNodeAuth: () => ({
    authenticate: async () => {
      world.clerkCalls += 1;
      return null;
    },
  }),
  bearerToken: () => null,
  cookieValue: () => null,
  readConfig: () => ({ frontendApi: "https://clerk.example.test", allowedOrigins: [] }),
  remoteKeys: () => ({}),
  verifySessionToken: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: async ({ where }: { where: { clerkId: string } }) => world.rows.get(where.clerkId) ?? null },
    suspensionAfterDeletion: { findFirst: async () => null },
  },
}));
vi.mock("@/lib/session-sync", () => ({ syncSession: async (user: unknown) => user }));
vi.mock("next/headers", () => ({ headers: async () => world.headers, cookies: async () => ({ set: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("redirect"), { to });
  },
}));

const CHAT = "https://chat.thecord.konradsystems.se";
const KEY = Buffer.alloc(32, 7).toString("base64");

function request(host: string, cookie?: string): Headers {
  return new Headers({ host, ...(cookie ? { cookie } : {}) });
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("TWO_FACTOR_KEY", KEY);
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.stubEnv("CHAT_ORIGIN", CHAT);
  world.clerkCalls = 0;
  world.rows.clear();
  world.rows.set("user_1", { id: "u1", clerkId: "user_1", sealedEmail: "a@example.se", orphanedAt: null });
  world.headers = request("chat.thecord.konradsystems.se");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  const { setClerkApi } = await import("@/lib/clerk-api");
  setClerkApi();
});

async function ready(status: "active" | "ended" = "active") {
  const { setClerkApi } = await import("@/lib/clerk-api");
  setClerkApi({ getUser: async () => ({ status: "unavailable" }), getSession: async () => ({ status }) });
  const { resetLiveSessions, signChatSession } = await import("@/lib/chat-session");
  // what was learned of a session is kept for the process, not for the module
  resetLiveSessions();
  return signChatSession({ clerkId: "user_1", sessionId: "sess_1" });
}

describe("a request to the chat origin", () => {
  it("is the person the chat cookie names, with no call to Clerk's auth()", async () => {
    const cookie = await ready();
    const { getAuthenticatedUser } = await import("@/lib/auth");
    const user = await getAuthenticatedUser(request("chat.thecord.konradsystems.se", `thecord_chat=${cookie}`));
    expect(user?.clerkId).toBe("user_1");
    expect(world.clerkCalls).toBe(0);
  });

  it("is the person for an upload route, which the proxy does not run on, as well", async () => {
    const cookie = await ready();
    const { getAuthenticatedUser } = await import("@/lib/auth");
    const user = await getAuthenticatedUser(request("chat.thecord.konradsystems.se", `thecord_chat=${cookie}`), { outsideProxy: true });
    expect(user?.clerkId).toBe("user_1");
    expect(world.clerkCalls).toBe(0);
  });

  it("is nobody with no cookie, a forged cookie, an ended Clerk session, an orphaned account or an account the app does not know", async () => {
    const { getAuthenticatedUser } = await import("@/lib/auth");
    const host = "chat.thecord.konradsystems.se";
    expect(await getAuthenticatedUser(request(host))).toBeNull();
    expect(await getAuthenticatedUser(request(host, "thecord_chat=abc.def"))).toBeNull();
    const cookie = await ready("ended");
    expect(await getAuthenticatedUser(request(host, `thecord_chat=${cookie}`))).toBeNull();
    const live = await ready();
    world.rows.set("user_1", { id: "u1", clerkId: "user_1", sealedEmail: "a@example.se", orphanedAt: new Date() });
    expect(await getAuthenticatedUser(request(host, `thecord_chat=${live}`))).toBeNull();
    world.rows.clear();
    expect(await getAuthenticatedUser(request(host, `thecord_chat=${live}`))).toBeNull();
    expect(world.clerkCalls).toBe(0);
  });

  it("gives the second factor the Clerk session id of the cookie, and no impersonation", async () => {
    const cookie = await ready();
    const { readSession } = await import("@/lib/second-factor/session");
    expect(await readSession(request("chat.thecord.konradsystems.se", `thecord_chat=${cookie}`), {})).toEqual({ sessionId: "sess_1", impersonated: false });
    expect(await readSession(request("chat.thecord.konradsystems.se"), {})).toEqual({ sessionId: null, impersonated: false });
    expect(world.clerkCalls).toBe(0);
  });

  it("sends a visitor with no session to start the way in on the chat origin, and asks Clerk for nothing", async () => {
    const { redirectToSignIn } = await import("@/lib/auth");
    // the proxy marks a request it served for the chat origin
    world.headers = new Headers({ host: "chat.thecord.konradsystems.se", "x-chat-origin": "1" });
    await expect(redirectToSignIn("/servers")).rejects.toMatchObject({ to: `${CHAT}/chat-start?to=%2Fservers` });
    expect(world.clerkCalls).toBe(0);
  });

  it("does not take the chat cookie on the main origin", async () => {
    const cookie = await ready();
    const { readSession } = await import("@/lib/second-factor/session");
    await expect(readSession(request("thecord.konradsystems.se", `thecord_chat=${cookie}`), {})).rejects.toThrow("Clerk has no context");
    expect(world.clerkCalls).toBe(1);
  });
});

describe("the proxy on the chat origin", () => {
  it("does not run Clerk's proxy, and is signed in when the cookie is signed", async () => {
    const { createSessionProxy } = await import("@/lib/session-proxy");
    const cookie = await ready();
    const seen: boolean[] = [];
    const proxy = createSessionProxy({
      AUTH_MODE: "clerk",
      CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("clerk.example.accounts.dev$")}`,
      AUTH_ALLOWED_ORIGINS: CHAT,
      E2EE_ENABLED: "true",
      CHAT_ORIGIN: CHAT,
    }).withMiddleware((_request, _event, session) => {
      seen.push(session.signedIn);
    });
    await proxy(new NextRequest(`${CHAT}/servers`, { headers: { host: "chat.thecord.konradsystems.se" } }), {} as never);
    await proxy(new NextRequest(`${CHAT}/servers`, { headers: { host: "chat.thecord.konradsystems.se", cookie: `thecord_chat=${cookie}` } }), {} as never);
    await proxy(new NextRequest(`${CHAT}/servers`, { headers: { host: "chat.thecord.konradsystems.se", cookie: "thecord_chat=a.b" } }), {} as never);
    expect(seen).toEqual([false, true, false]);
    expect(world.clerkCalls).toBe(0);
  });
});
