// @vitest-environment node
// The way into the chat origin with the closed beta on (BETA_CLOSED=true) and with TheCord open to everyone, and CHAT_ORIGIN set. The real
// auth.ts, the real routes and the real second-factor gate run; only Clerk, next/headers, next/navigation and the tables are faked.
// A browser is walked from request to request with a cookie jar, and every hop is counted, so a loop is a failure of the count.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  signedIn: false,
  factor: true,
  headers: new Headers(),
  rows: new Map<string, { id: string; clerkId: string; email: string; sealedEmail: string; orphanedAt: Date | null }>(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: world.signedIn ? "user_1" : null,
    sessionId: world.signedIn ? "sess_1" : null,
    sessionClaims: {},
    redirectToSignIn: ({ returnBackUrl }: { returnBackUrl: string }) => {
      throw Object.assign(new Error("clerk sign-in"), { to: `https://clerk.example/sign-in?return=${encodeURIComponent(returnBackUrl)}` });
    },
  }),
}));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  createClerkAuth: () => ({ getAppUser: async () => (world.signedIn ? world.rows.get("user_1") ?? null : null) }),
  deleteClerkUser: vi.fn(),
}));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({
  createNodeAuth: () => ({ authenticate: async () => null }),
  bearerToken: () => null,
  cookieValue: () => null,
  readConfig: () => ({ frontendApi: "https://clerk.example.test", allowedOrigins: [] }),
  remoteKeys: () => ({}),
  verifySessionToken: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: async ({ where }: { where: { clerkId: string } }) => world.rows.get(where.clerkId) ?? null } },
}));
vi.mock("@/lib/session-sync", () => ({ syncSession: async (user: unknown) => user }));
vi.mock("@/lib/second-factor/store", () => ({ hasFactor: async () => world.factor, factorStatus: async () => ({ totp: world.factor, passkeys: 0 }) }));
vi.mock("next/headers", () => ({ headers: async () => world.headers, cookies: async () => ({ set: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("redirect"), { to });
  },
}));

const CHAT = "https://chat.thecord.konradsystems.se";
const MAIN = "https://thecord.konradsystems.se";
const MAX_HOPS = 12;

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.stubEnv("CHAT_ORIGIN", CHAT);
  vi.stubEnv("BETA_CLOSED", "true");
  vi.stubEnv("TESTER_EMAILS", "tester@example.se");
  world.signedIn = false;
  world.factor = true;
  world.rows.clear();
  world.rows.set("user_1", { id: "u1", clerkId: "user_1", email: "tester@example.se", sealedEmail: "tester@example.se", orphanedAt: null });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  const { setClerkApi } = await import("@/lib/clerk-api");
  setClerkApi();
});

const chatHeaders = (path = "/servers") => new Headers({ host: new URL(CHAT).host, "x-chat-origin": "1", "x-site-path": path });
const mainHeaders = () => new Headers({ host: new URL(MAIN).host });

describe("redirectToSignIn with the closed beta on", () => {
  it("on the chat origin starts the way in, whatever the beta says", async () => {
    const { redirectToSignIn } = await import("@/lib/auth");
    world.headers = chatHeaders();
    await expect(redirectToSignIn("/servers/1/2")).rejects.toMatchObject({ to: `${CHAT}/chat-start?to=%2Fservers%2F1%2F2` });
    await expect(redirectToSignIn("/en/messages")).rejects.toMatchObject({ to: `${CHAT}/chat-start?to=%2Fen%2Fmessages` });
  });

  it("on the main origin still goes to the start page, which holds the testers' link", async () => {
    const { redirectToSignIn } = await import("@/lib/auth");
    world.headers = mainHeaders();
    await expect(redirectToSignIn("/settings")).rejects.toMatchObject({ to: "/" });
    await expect(redirectToSignIn("/en/settings")).rejects.toMatchObject({ to: "/en" });
  });
});

/** A browser: a jar of cookies per host, and the answer of whichever part of the app serves each address. */
async function browser() {
  const { chatServes, isChatPath } = await import("@/lib/chat-origin");
  const { getAuthenticatedUser, redirectToSignIn } = await import("@/lib/auth");
  const { setClerkApi } = await import("@/lib/clerk-api");
  const { resetLiveSessions, resetSpentTickets } = await import("@/lib/chat-session");
  const { signProof } = await import("@/lib/second-factor/proof");
  const { default: HomePage } = await import("@/site/pages/HomePage");
  const { GET: start } = await import("@/app/chat-start/route");
  const { GET: enter } = await import("@/app/chat-enter/route");
  const { GET: exchange } = await import("@/app/chat-session/route");
  setClerkApi({ getUser: async () => ({ status: "unavailable" }), getSession: async () => ({ status: "active" }) });
  resetLiveSessions();
  resetSpentTickets();

  const jar = new Map<string, Map<string, string>>();
  const cookies = (host: string) => (jar.get(host) ?? jar.set(host, new Map()).get(host)!);
  const now = Date.now();
  // What the main origin holds for a person who has shown their second step
  const showFactor = () => cookies(new URL(MAIN).host).set("thecord_2fa", signProof({ userId: "u1", sessionId: "sess_1", verifiedAt: now, renewedAt: now }));
  if (world.signedIn && world.factor) showFactor();

  type Answer = { status: number; to?: string };
  const redirectOf = (error: unknown): Answer => {
    const to = (error as { to?: string }).to;
    if (!to) throw error;
    return { status: 307, to };
  };

  async function serve(url: URL): Promise<Answer> {
    const host = url.host;
    const cookie = [...cookies(host)].map(([k, v]) => `${k}=${v}`).join("; ");
    const onChat = host === new URL(CHAT).host;
    const request = new NextRequest(url, { headers: { host, ...(cookie ? { cookie } : {}) } });
    const take = (response: Response): Answer => {
      for (const set of response.headers.getSetCookie()) {
        const [pair, ...attrs] = set.split(";");
        const [name, ...value] = pair.split("=");
        if (attrs.some((a) => /max-age=0/i.test(a))) cookies(host).delete(name);
        else cookies(host).set(name, value.join("="));
      }
      return { status: response.status, to: response.headers.get("location") ?? undefined };
    };
    // src/proxy.ts: each origin sends the other's pages across
    if (onChat && !chatServes(url.pathname)) return { status: 307, to: `${MAIN}${url.pathname}${url.search}` };
    if (!onChat && isChatPath(url.pathname)) return { status: 307, to: `${CHAT}${url.pathname}${url.search}` };
    // next/headers is the request being served
    world.headers = new Headers(request.headers);
    if (onChat) {
      world.headers.set("x-chat-origin", "1");
      world.headers.set("x-site-path", url.pathname);
    }
    // a route handler's redirect() throws, and Next turns it into the answer
    const handler = { "/chat-start": start, "/chat-session": exchange, "/chat-enter": enter }[url.pathname];
    if (handler) {
      try {
        return take(await handler(request));
      } catch (error) {
        return redirectOf(error);
      }
    }
    try {
      if (url.pathname === "/" || url.pathname === "/en") {
        await HomePage({ lang: url.pathname === "/" ? "sv" : "en" });
        return { status: 200 };
      }
      // the second-factor screen, which the settings address shows to a session that has not shown one (SecondFactorBarrier)
      if (url.pathname === "/settings" && !cookies(host).has("thecord_2fa")) return { status: 200 };
      // a page of the chat client: the unauthenticated branch every one of them has
      const user = await getAuthenticatedUser(world.headers);
      if (!user) await redirectToSignIn(url.pathname);
      return { status: 200 };
    } catch (error) {
      return redirectOf(error);
    }
  }

  /** Follows redirects from an address and lists every address visited. */
  async function visit(start: string): Promise<{ path: string[]; last: Answer; jar: typeof jar; at?: URL }> {
    const path: string[] = [];
    let url = new URL(start);
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      path.push(`${url.origin}${url.pathname}`);
      if (url.host === "clerk.example") return { path, last: { status: 200, to: url.searchParams.get("return")! }, jar };
      const answer = await serve(url);
      if (!answer.to) return { path, last: answer, jar, at: url };
      url = new URL(answer.to, url);
    }
    throw new Error(`more than ${MAX_HOPS} hops: ${path.join(" -> ")}`);
  }

  return { visit, cookies, showFactor };
}

describe("a browser walked through the whole way in, with the closed beta on", () => {
  it("a signed-in tester arriving at the chat origin with no chat cookie ends on the page with the cookie, in a bounded number of hops", async () => {
    world.signedIn = true;
    const { visit, cookies } = await browser();
    const { path, last } = await visit(`${CHAT}/servers`);
    expect(path).toEqual([
      `${CHAT}/servers`,
      `${CHAT}/chat-start`,
      `${MAIN}/chat-enter`,
      `${CHAT}/chat-session`,
      `${CHAT}/servers`,
    ]);
    expect(last.status).toBe(200);
    const chat = cookies(new URL(CHAT).host);
    expect(chat.get("thecord_chat")).toBeTruthy();
    expect(chat.get("thecord_2fa")).toBeTruthy();
    expect(chat.has("thecord_enter")).toBe(false);
  });

  it("the same from the main origin's start page: signed in, it leads to the servers and the way in runs once", async () => {
    world.signedIn = true;
    const { visit } = await browser();
    const { path, last } = await visit(`${MAIN}/`);
    expect(path).toEqual([
      `${MAIN}/`,
      `${MAIN}/servers`,
      `${CHAT}/servers`,
      `${CHAT}/chat-start`,
      `${MAIN}/chat-enter`,
      `${CHAT}/chat-session`,
      `${CHAT}/servers`,
    ]);
    expect(last.status).toBe(200);
  });

  it("a signed-out visitor ends on the main origin's start page, with no cookie of the chat origin and no cycle", async () => {
    world.signedIn = false;
    const { visit, cookies } = await browser();
    const { path, last } = await visit(`${CHAT}/servers`);
    expect(path).toEqual([`${CHAT}/servers`, `${CHAT}/chat-start`, `${MAIN}/chat-enter`, `${MAIN}/`]);
    expect(last.status).toBe(200);
    expect(cookies(new URL(CHAT).host).has("thecord_chat")).toBe(false);
  });

  it("a person Clerk signed in whose address is not a tester's is turned away on the start page after one round, not sent round again", async () => {
    world.signedIn = true;
    world.rows.set("user_1", { id: "u1", clerkId: "user_1", email: "stranger@example.se", sealedEmail: "stranger@example.se", orphanedAt: null });
    const { visit, cookies } = await browser();
    const { path, last } = await visit(`${CHAT}/servers`);
    expect(path).toEqual([`${CHAT}/servers`, `${CHAT}/chat-start`, `${MAIN}/chat-enter`, `${MAIN}/`]);
    expect(last.status).toBe(200);
    expect(cookies(new URL(CHAT).host).has("thecord_chat")).toBe(false);
  });
});

describe("the same with TheCord open to everyone", () => {
  beforeEach(() => {
    vi.stubEnv("BETA_CLOSED", "false");
    world.rows.set("user_1", { id: "u1", clerkId: "user_1", email: "somebody.new@example.se", sealedEmail: "somebody.new@example.se", orphanedAt: null });
  });

  it("sends a signed-out visitor who opens a chat link to the sign-in, which leads back to that link", async () => {
    const { visit, cookies, showFactor } = await browser();
    const { path, last } = await visit(`${CHAT}/servers/s1/c1`);
    expect(path).toEqual([`${CHAT}/servers/s1/c1`, `${CHAT}/chat-start`, `${MAIN}/chat-enter`, "https://clerk.example/sign-in"]);
    expect(cookies(new URL(CHAT).host).has("thecord_chat")).toBe(false);

    // They sign in at Clerk and show their second step
    world.signedIn = true;
    showFactor();
    const after = await visit(last.to!);
    expect(after.path).toEqual([`${MAIN}/chat-enter`, `${CHAT}/chat-session`, `${CHAT}/servers/s1/c1`]);
    expect(after.last.status).toBe(200);
    expect(cookies(new URL(CHAT).host).get("thecord_chat")).toBeTruthy();
  });

  it("walks a brand-new person, who has no second step yet, through setting one up and on to the page they came for", async () => {
    world.factor = false;
    const { visit, cookies, showFactor } = await browser();
    const signIn = (await visit(`${CHAT}/meddelanden`)).last.to!;
    world.signedIn = true;
    // No address is on a list, and the person is let in as far as the second step, which has to be set up first
    const gate = await visit(signIn);
    expect(gate.path).toEqual([`${MAIN}/chat-enter`, `${MAIN}/settings`]);
    expect(gate.last.status).toBe(200);
    expect(cookies(new URL(CHAT).host).has("thecord_chat")).toBe(false);

    // The screen leads back by the address it was given (SecondFactorGate)
    const { enterReturn } = await import("@/lib/chat-origin");
    const back = enterReturn(gate.at!.search);
    expect(back).toMatch(/^\/chat-enter\?/);
    world.factor = true;
    showFactor();
    const after = await visit(`${MAIN}${back}`);
    expect(after.path).toEqual([`${MAIN}/chat-enter`, `${CHAT}/chat-session`, `${CHAT}/meddelanden`]);
    expect(after.last.status).toBe(200);
  });

  it("gives them an hour for it, since an authenticator app may have to be installed first", async () => {
    const { ENTER_TTL_MS } = await import("@/lib/chat-session");
    expect(ENTER_TTL_MS).toBe(60 * 60_000);
  });

  it("starts nobody who is signed out on the closed page", async () => {
    const { redirectToSignIn } = await import("@/lib/auth");
    world.headers = mainHeaders();
    await expect(redirectToSignIn("/en/settings")).rejects.toMatchObject({ to: expect.stringContaining("clerk.example") });
  });
});

describe("a person whose account is suspended, walked through the way in", () => {
  it.each([
    ["/servers", "/"],
    ["/en/servers/s1", "/en"],
  ])("from %s ends on the start page of that language, with no ticket and no chat cookie", async (from, home) => {
    vi.stubEnv("BETA_CLOSED", "");
    world.signedIn = true;
    world.rows.set("user_1", { id: "u1", clerkId: "user_1", sealedEmail: "tester@example.se", orphanedAt: null, suspendedAt: new Date(), suspendedUntil: null } as never);
    const { visit, cookies } = await browser();
    const { path, last } = await visit(`${CHAT}/chat-start?to=${encodeURIComponent(from)}`);
    expect(path).toEqual([`${CHAT}/chat-start`, `${MAIN}/chat-enter`, `${MAIN}${home}`]);
    expect(last.status).toBe(200);
    expect(cookies(new URL(CHAT).host).get("thecord_chat")).toBeUndefined();
  });
});
