// @vitest-environment node
// The three routes of the way in, run one after the other the way a browser does, and the chat origin's reading of the result.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setClerkApi } from "@/lib/clerk-api";
import { chatSessionOf, resetLiveSessions, resetSpentTickets } from "@/lib/chat-session";

const state = vi.hoisted(() => ({
  user: null as { id: string; clerkId: string } | null,
  session: { sessionId: "sess_1" as string | null, impersonated: false },
  signInTo: null as string | null,
}));
vi.mock("@/lib/auth", () => ({
  getSessionState: async () => ({ user: state.user, betaClosed: false }),
  redirectToSignIn: async (to: string) => {
    state.signInTo = to;
    return new Response(null, { status: 307, headers: { location: `https://clerk.example/sign-in?return=${encodeURIComponent(to)}` } });
  },
}));
vi.mock("@/lib/second-factor/session", () => ({ readSession: async () => state.session }));

import { GET as enter } from "@/app/chat-enter/route";
import { GET as start } from "@/app/chat-start/route";
import { GET as exchange } from "@/app/chat-session/route";

const CHAT = "https://chat.thecord.konradsystems.se";
const MAIN = "https://thecord.konradsystems.se";
const CHAT_HOST = "chat.thecord.konradsystems.se";
const MAIN_HOST = "thecord.konradsystems.se";

const get = (url: string, host: string, cookie?: string) => new NextRequest(url, { headers: { host, ...(cookie ? { cookie } : {}) } });
const cookieOf = (response: Response, name: string) => response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
const valueOf = (setCookie: string) => setCookie.split(";")[0].split("=").slice(1).join("=");

function clerk(status: "active" | "ended" | "unavailable") {
  setClerkApi({ getUser: async () => ({ status: "unavailable" }), getSession: async () => ({ status }) });
}

beforeEach(() => {
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.stubEnv("CHAT_ORIGIN", CHAT);
  state.user = { id: "u1", clerkId: "user_1" };
  state.session = { sessionId: "sess_1", impersonated: false };
  state.signInTo = null;
  resetSpentTickets();
  resetLiveSessions();
  clerk("active");
});
afterEach(() => {
  vi.unstubAllEnvs();
  setClerkApi();
});

/** What a browser does from /chat-start to the chat page; returns each answer. */
async function walk(to = "/servers/1") {
  const first = await start(get(`${CHAT}/chat-start?to=${encodeURIComponent(to)}`, CHAT_HOST));
  const enterUrl = new URL(first.headers.get("location")!);
  const nonce = valueOf(cookieOf(first, "thecord_enter")!);
  const second = await enter(get(enterUrl.toString(), MAIN_HOST));
  return { first, enterUrl, nonce, second };
}

describe("the way in, step by step", () => {
  it("starts on the chat origin: a nonce cookie of this origin, and the hash of it to the main origin", async () => {
    const { first, enterUrl, nonce } = await walk("/en/servers");
    expect(first.status).toBe(303);
    expect(enterUrl.origin).toBe(MAIN);
    expect(enterUrl.pathname).toBe("/chat-enter");
    expect(enterUrl.searchParams.get("to")).toBe("/en/servers");
    expect(enterUrl.searchParams.get("n")).not.toBe(nonce);
    const cookie = cookieOf(first, "thecord_enter")!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(first.headers.get("cache-control")).toBe("no-store");
  });

  it("makes a ticket on the main origin for a person who is signed in, and hands it to the chat origin", async () => {
    const { second } = await walk();
    expect(second.status).toBe(303);
    const to = new URL(second.headers.get("location")!);
    expect(to.origin).toBe(CHAT);
    expect(to.pathname).toBe("/chat-session");
    expect(to.searchParams.get("ticket")).toBeTruthy();
    expect(second.headers.get("referrer-policy")).toBe("no-referrer");
    expect(second.headers.get("set-cookie")).toBeNull();
  });

  it("sends a person who is not signed in to sign in and back to the same address, then on", async () => {
    state.user = null;
    const { enterUrl, second } = await walk();
    expect(second.status).toBe(307);
    expect(state.signInTo).toBe(enterUrl.toString());
    expect(second.headers.get("location")).toContain("clerk.example");
  });

  it("gives the browser the chat cookie for the ticket, and lands on the page", async () => {
    const { nonce, second } = await walk("/servers/1/2");
    const last = await exchange(get(second.headers.get("location")!, CHAT_HOST, `thecord_enter=${nonce}`));
    expect(last.status).toBe(303);
    expect(last.headers.get("location")).toBe(`${CHAT}/servers/1/2`);
    expect(last.headers.get("referrer-policy")).toBe("no-referrer");
    const session = cookieOf(last, "thecord_chat")!;
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/Secure|SameSite=lax/i);
    expect(session).not.toMatch(/Domain=/i);
    expect(cookieOf(last, "thecord_enter")).toMatch(/Max-Age=0/i);
    // and the chat origin knows who it is
    const who = await chatSessionOf(new Headers({ cookie: `thecord_chat=${valueOf(session)}` }));
    expect(who).toEqual({ clerkId: "user_1", sessionId: "sess_1" });
  });
});

describe("what the way in refuses", () => {
  it("a ticket used twice", async () => {
    const { nonce, second } = await walk();
    const url = second.headers.get("location")!;
    expect((await exchange(get(url, CHAT_HOST, `thecord_enter=${nonce}`))).status).toBe(303);
    const again = await exchange(get(url, CHAT_HOST, `thecord_enter=${nonce}`));
    expect(again.status).toBe(403);
    expect(cookieOf(again, "thecord_chat")).toBeUndefined();
  });

  it("a ticket from another browser: no nonce, or somebody else's", async () => {
    const { second } = await walk();
    const url = second.headers.get("location")!;
    const none = await exchange(get(url, CHAT_HOST));
    expect(none.status).toBe(403);
    expect(cookieOf(none, "thecord_chat")).toBeUndefined();
    const other = await start(get(`${CHAT}/chat-start`, CHAT_HOST));
    const wrong = await exchange(get(url, CHAT_HOST, `thecord_enter=${valueOf(cookieOf(other, "thecord_enter")!)}`));
    expect(wrong.status).toBe(403);
    expect(cookieOf(wrong, "thecord_chat")).toBeUndefined();
  });

  it("a ticket that is not one", async () => {
    for (const ticket of ["abc", "a.b", ""]) {
      const response = await exchange(get(`${CHAT}/chat-session?ticket=${ticket}`, CHAT_HOST, "thecord_enter=x"));
      expect([400, 403], ticket).toContain(response.status);
      expect(cookieOf(response, "thecord_chat")).toBeUndefined();
    }
  });

  it("a Clerk session that has ended, and one Clerk cannot be asked about, without a redirect to anywhere", async () => {
    for (const [status, code] of [["ended", 403], ["unavailable", 503]] as const) {
      resetLiveSessions();
      clerk("active");
      const { nonce, second } = await walk();
      clerk(status);
      const response = await exchange(get(second.headers.get("location")!, CHAT_HOST, `thecord_enter=${nonce}`));
      expect(response.status, status).toBe(code);
      expect(response.headers.get("location"), status).toBeNull();
      expect(cookieOf(response, "thecord_chat"), status).toBeUndefined();
    }
  });

  it("no ticket for an impersonated session, or one with no id", async () => {
    state.session = { sessionId: "sess_1", impersonated: true };
    expect((await walk()).second.status).toBe(403);
    state.session = { sessionId: null, impersonated: false };
    expect((await walk()).second.status).toBe(401);
  });

  it("a nonce hash that is not one: the way in starts again from the chat origin", async () => {
    const response = await enter(get(`${MAIN}/chat-enter?to=%2Fservers&n=nope`, MAIN_HOST));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${CHAT}/chat-start?to=%2Fservers`);
  });

  it("an address for `to` that is not a chat page: the servers", async () => {
    for (const to of ["https://evil.example/", "//evil.example", "/settings"]) {
      const { enterUrl, second } = await walk(to);
      expect(enterUrl.searchParams.get("to"), to).toBe("/servers");
      expect(second.status).toBe(303);
    }
  });

  it("the start and the exchange on the main origin, and all three with the split off", async () => {
    expect((await start(get(`${MAIN}/chat-start`, MAIN_HOST))).status).toBe(404);
    expect((await exchange(get(`${MAIN}/chat-session?ticket=x`, MAIN_HOST))).status).toBe(404);
    vi.stubEnv("E2EE_ENABLED", "false");
    expect((await start(get(`${CHAT}/chat-start`, CHAT_HOST))).status).toBe(404);
    expect((await exchange(get(`${CHAT}/chat-session?ticket=x`, CHAT_HOST))).status).toBe(404);
    expect((await enter(get(`${MAIN}/chat-enter?to=%2Fservers`, MAIN_HOST))).status).toBe(404);
  });

  it("no application key: 503, nothing signed", async () => {
    vi.stubEnv("TWO_FACTOR_KEY", "");
    expect((await enter(get(`${MAIN}/chat-enter?to=%2Fservers&n=${"a".repeat(43)}`, MAIN_HOST))).status).toBe(503);
    expect((await start(get(`${CHAT}/chat-start`, CHAT_HOST))).status).toBe(303);
    expect((await exchange(get(`${CHAT}/chat-session?ticket=a.b`, CHAT_HOST, "thecord_enter=x"))).status).toBe(503);
  });
});
