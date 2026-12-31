// @vitest-environment node
// How TheCord's own second factor crosses to the chat origin (docs/decisions/chat-origin.md, "How the second factor crosses"):
// the main origin's /chat-enter runs the gate and puts the time the factor was shown in the ticket, /chat-session writes the
// chat origin's own proof from it, and the chat origin's gate and ten-minute rule read that proof unchanged. The gate, the
// proof, the chat session and the three routes are the real ones; Clerk, the table of factors and the page's redirect are stood in for.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setClerkApi } from "@/lib/clerk-api";
import { enterReturn } from "@/lib/chat-origin";
import { redeemTicket, resetLiveSessions, resetSpentTickets, signChatSession } from "@/lib/chat-session";
import { PATH_HEADER } from "@/site/request-path";
import { FRESH_PROOF_MS, relyingParty } from "@/lib/second-factor/config";
import { requireFreshProof, secondFactorGate } from "@/lib/second-factor/gate";
import { readProof, signProof } from "@/lib/second-factor/proof";
import { newChallenge, verifyAssertion, verifyRegistration } from "@/lib/second-factor/webauthn";
import { FakeAuthenticator } from "./fake-authenticator";

const state = vi.hoisted(() => ({
  user: null as { id: string; clerkId: string } | null,
  /** The Clerk session id the main origin's own reading gives. */
  mainSession: "sess_1" as string | null,
  impersonated: false,
  hasFactor: true,
  signInTo: null as string | null,
}));

vi.mock("@/lib/auth", () => ({
  getSessionState: async () => ({ user: state.user, betaClosed: false }),
  redirectToSignIn: async (to: string) => {
    state.signInTo = to;
    return new Response(null, { status: 307, headers: { location: `https://clerk.example/sign-in?return=${encodeURIComponent(to)}` } });
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ sessionId: state.mainSession, sessionClaims: state.impersonated ? { act: { sub: "admin" } } : {} }),
}));
vi.mock("@/lib/second-factor/store", () => ({
  hasFactor: async () => state.hasFactor,
  factorStatus: async () => ({ totp: true, passkeys: 0 }),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("redirect"), { to });
  },
}));

import { GET as enter } from "@/app/chat-enter/route";
import { GET as start } from "@/app/chat-start/route";
import { GET as exchange } from "@/app/chat-session/route";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";

const CHAT = "https://chat.thecord.konradsystems.se";
const MAIN = "https://thecord.konradsystems.se";
const CHAT_HOST = "chat.thecord.konradsystems.se";
const MAIN_HOST = "thecord.konradsystems.se";
const PERSON = { id: "u_db_1", clerkId: "user_1" };

const get = (url: string, host: string, cookie?: string) => new NextRequest(url, { headers: { host, ...(cookie ? { cookie } : {}) } });
const cookieOf = (response: Response, name: string) => response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
const valueOf = (setCookie: string) => setCookie.split(";")[0].split("=").slice(1).join("=");
const userRow = () => ({ ...PERSON }) as never;

/** The proof cookie the main origin holds for this person, shown `ago` ms ago. */
const mainProof = (ago = 0, sessionId = "sess_1") => {
  const now = Date.now();
  return `thecord_2fa=${signProof({ userId: PERSON.id, sessionId, verifiedAt: now - ago, renewedAt: now })}`;
};

beforeEach(() => {
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.stubEnv("CHAT_ORIGIN", CHAT);
  // The suites that run on the demo login are the one exemption from the factor; this one is about the factor
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  state.user = { ...PERSON };
  state.mainSession = "sess_1";
  state.impersonated = false;
  state.hasFactor = true;
  state.signInTo = null;
  resetSpentTickets();
  resetLiveSessions();
  setClerkApi({ getUser: async () => ({ status: "unavailable" }), getSession: async () => ({ status: "active" }) });
});
afterEach(() => {
  vi.unstubAllEnvs();
  setClerkApi();
});

/** What a browser does from /chat-start to the main origin's answer. */
async function toMain(cookie: string, to = "/servers/1") {
  const first = await start(get(`${CHAT}/chat-start?to=${encodeURIComponent(to)}`, CHAT_HOST));
  const enterUrl = new URL(first.headers.get("location")!);
  const nonce = valueOf(cookieOf(first, "thecord_enter")!);
  const second = await enter(get(enterUrl.toString(), MAIN_HOST, cookie));
  return { enterUrl, nonce, second };
}

/** The chat origin's request headers for a browser that holds what /chat-session set. */
function chatHeaders(last: Response, extra: Record<string, string> = {}): Headers {
  const jar = ["thecord_chat", "thecord_2fa"].flatMap((name) => {
    const set = cookieOf(last, name);
    return set ? [`${name}=${valueOf(set)}`] : [];
  });
  return new Headers({ host: CHAT_HOST, cookie: jar.join("; "), ...extra });
}

describe("/chat-enter on the main origin runs the second-factor gate first", () => {
  it("sends a person whose session has not shown the factor to the main origin's second-factor screen, with the way back to this same address", async () => {
    const { enterUrl, second } = await toMain("");
    expect(second.status).toBe(303);
    const to = new URL(second.headers.get("location")!);
    expect(to.origin).toBe(MAIN);
    expect(to.pathname).toBe("/settings");
    expect(to.searchParams.get("enter")).toBe(`${enterUrl.pathname}${enterUrl.search}`);
    // the screen follows that parameter only when it is exactly such a path
    expect(enterReturn(to.search)).toBe(`${enterUrl.pathname}${enterUrl.search}`);
    expect(second.headers.get("set-cookie")).toBeNull();
    expect(second.headers.get("cache-control")).toBe("no-store");
  });

  it("uses the screen of the page's language", async () => {
    const { second } = await toMain("", "/en/servers/1");
    expect(new URL(second.headers.get("location")!).pathname).toBe("/en/settings");
  });

  it("does the same for a person with no factor at all (the set-up is the screen)", async () => {
    state.hasFactor = false;
    const { second } = await toMain(mainProof());
    expect(second.status).toBe(303);
    expect(new URL(second.headers.get("location")!).pathname).toBe("/settings");
  });

  it("does the same for a proof that belongs to another Clerk session", async () => {
    const { second } = await toMain(mainProof(0, "sess_other"));
    expect(new URL(second.headers.get("location")!).pathname).toBe("/settings");
  });

  it("makes no ticket for the session until the factor is shown, and a ticket once it is, carrying when it was shown", async () => {
    const shown = 3 * 60_000;
    const before = Date.now();
    const { second } = await toMain(mainProof(shown));
    const to = new URL(second.headers.get("location")!);
    expect(to.origin).toBe(CHAT);
    expect(to.pathname).toBe("/chat-session");
    const ticket = redeemTicket(to.searchParams.get("ticket")!);
    expect(ticket).toMatchObject({ clerkId: "user_1", userId: PERSON.id, sessionId: "sess_1", to: "/servers/1" });
    expect(ticket!.verifiedAt).toBeGreaterThanOrEqual(before - shown);
    expect(ticket!.verifiedAt).toBeLessThanOrEqual(Date.now() - shown);
  });

  it("still refuses an impersonated session and a session with no id, before and instead of the screen", async () => {
    state.impersonated = true;
    expect((await toMain("")).second.status).toBe(403);
    state.impersonated = false;
    state.mainSession = null;
    expect((await toMain("")).second.status).toBe(401);
  });

  it("sends a person who is not signed in to Clerk first, as before", async () => {
    state.user = null;
    const { enterUrl, second } = await toMain("");
    expect(second.status).toBe(307);
    expect(state.signInTo).toBe(enterUrl.toString());
  });
});

describe("/chat-session gives the chat origin the same proof", () => {
  async function through(ago: number) {
    const { nonce, second } = await toMain(mainProof(ago));
    const last = await exchange(get(second.headers.get("location")!, CHAT_HOST, `thecord_enter=${nonce}`));
    return last;
  }

  it("sets thecord_2fa on the chat host: host-only, HTTP-only, the same options as the main origin's", async () => {
    const last = await through(60_000);
    expect(last.status).toBe(303);
    const proof = cookieOf(last, "thecord_2fa")!;
    expect(proof).toMatch(/HttpOnly/i);
    expect(proof).toMatch(/SameSite=lax/i);
    expect(proof).toMatch(/Path=\//i);
    expect(proof).not.toMatch(/Domain=/i);
    expect(proof).toMatch(/Max-Age=43200/);
  });

  it("names the person's id and the Clerk session of the ticket, with verifiedAt from the main origin's proof and renewedAt now", async () => {
    const ago = 4 * 60_000;
    const before = Date.now();
    const last = await through(ago);
    const raw = valueOf(cookieOf(last, "thecord_2fa")!);
    const proof = readProof(new Headers({ cookie: `thecord_2fa=${raw}` }), PERSON.id, "sess_1", Date.now())!;
    expect(proof).not.toBeNull();
    expect(proof.verifiedAt).toBeLessThanOrEqual(Date.now() - ago);
    expect(proof.verifiedAt).toBeGreaterThanOrEqual(before - ago);
    expect(proof.renewedAt).toBeGreaterThanOrEqual(before);
    // for nobody else and no other session
    expect(readProof(new Headers({ cookie: `thecord_2fa=${raw}` }), "u_other", "sess_1", Date.now())).toBeNull();
    expect(readProof(new Headers({ cookie: `thecord_2fa=${raw}` }), PERSON.id, "sess_2", Date.now())).toBeNull();
  });

  it("sets no proof when it refuses the ticket", async () => {
    const { second } = await toMain(mainProof());
    const url = second.headers.get("location")!;
    const refused = await exchange(get(url, CHAT_HOST));
    expect(refused.status).toBe(403);
    expect(cookieOf(refused, "thecord_2fa")).toBeUndefined();
  });

  it("is a ticket from before this change (seven fields, version 1) refused with a 403 and no cookie at all", async () => {
    const { mac } = await import("@/lib/second-factor/crypto");
    const body = Buffer.from(JSON.stringify([1, "user_1", "sess_1", "h".repeat(43), "/servers/1", Date.now() + 30_000, "old_id"])).toString("base64url");
    const old = `${body}.${mac("chat-ticket", body)}`;
    const response = await exchange(get(`${CHAT}/chat-session?ticket=${old}`, CHAT_HOST, "thecord_enter=x"));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "ticket_invalid" });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("location")).toBeNull();
  });

  it("main gate ok -> ticket -> chat proof -> chat gate ok", async () => {
    // the main origin's gate, with the proof the person has there
    const main = await secondFactorGate(PERSON, new Headers({ host: MAIN_HOST, cookie: mainProof(60_000) }));
    expect(main.step).toBe("ok");
    const last = await through(60_000);
    // the chat origin's gate, with what /chat-session set in this browser
    const chat = await secondFactorGate(PERSON, chatHeaders(last));
    expect(chat.step).toBe("ok");
    expect(chat.session?.sessionId).toBe("sess_1");
    expect(chat.proof?.userId).toBe(PERSON.id);
  });

  it("the chat gate without that proof says verify, and with the proof of another session says verify", async () => {
    const last = await through(0);
    const bare = new Headers({ host: CHAT_HOST, cookie: `thecord_chat=${valueOf(cookieOf(last, "thecord_chat")!)}` });
    expect((await secondFactorGate(PERSON, bare)).step).toBe("verify");
    const wrongSession = new Headers({ host: CHAT_HOST, cookie: `thecord_chat=${valueOf(cookieOf(last, "thecord_chat")!)}; ${mainProof(0, "sess_9")}` });
    expect((await secondFactorGate(PERSON, wrongSession)).step).toBe("verify");
  });
});

describe("the ten-minute rule on the chat origin", () => {
  async function chatAfter(ago: number) {
    const { nonce, second } = await toMain(mainProof(ago));
    return chatHeaders(await exchange(get(second.headers.get("location")!, CHAT_HOST, `thecord_enter=${nonce}`)));
  }

  it("lets a destructive route through for a factor shown a minute ago", async () => {
    expect(await requireFreshProof(PERSON, await chatAfter(60_000))).toBeNull();
  });

  it("answers 403 reverification_required for one shown eleven minutes ago, as on the main origin", async () => {
    const headers = await chatAfter(FRESH_PROOF_MS + 60_000);
    const refused = await requireFreshProof(PERSON, headers);
    expect(refused?.status).toBe(403);
    expect(await refused?.json()).toEqual({ error: "reverification_required" });
    // and the page's gate still lets the person in: the ten minutes are the destructive routes' rule alone
    expect((await secondFactorGate(PERSON, headers)).step).toBe("ok");
  });

  it("is satisfied by a proof the chat origin's own verify route writes (grantProof sets verifiedAt to now on whichever host the request came to)", async () => {
    // what POST /api/user/second-factor/verify answers on the chat origin: a proof for this person and this session, shown now
    const now = Date.now();
    const cookie = `thecord_2fa=${signProof({ userId: PERSON.id, sessionId: "sess_1", verifiedAt: now, renewedAt: now })}`;
    const stale = await chatAfter(FRESH_PROOF_MS + 60_000);
    const chatCookie = (stale.get("cookie") ?? "").split("; ").find((c) => c.startsWith("thecord_chat="))!;
    expect(await requireFreshProof(PERSON, new Headers({ host: CHAT_HOST, cookie: `${chatCookie}; ${cookie}` }))).toBeNull();
  });
});

describe("a step that is not ok on the chat origin goes round the way in and never to a verify page that bounces", () => {
  const headersAt = (path: string, issuedAgo: number) =>
    new Headers({
      host: CHAT_HOST,
      cookie: `thecord_chat=${signChatSession({ clerkId: "user_1", sessionId: "sess_1" }, Date.now() - issuedAgo)}`,
      [PATH_HEADER]: path,
    });
  const redirected = async (run: () => Promise<unknown>): Promise<string | null> => {
    try {
      await run();
      return null;
    } catch (error) {
      return (error as { to?: string }).to ?? null;
    }
  };

  it("for a person who must verify: to /chat-start on the chat origin, back to the same page", async () => {
    const to = await redirected(() => secondFactorBarrier(userRow(), headersAt("/servers/1/2", 5 * 60_000)));
    expect(to).toBe(`${CHAT}/chat-start?to=${encodeURIComponent("/servers/1/2")}`);
    // never a page of the main origin, never a verify page of this one
    expect(new URL(to!).origin).toBe(CHAT);
    expect(to).not.toMatch(/settings|verify/);
  });

  it("for a person who must enrol, the same", async () => {
    state.hasFactor = false;
    const to = await redirected(() => secondFactorBarrier(userRow(), headersAt("/en/messages", 5 * 60_000)));
    expect(to).toBe(`${CHAT}/chat-start?to=${encodeURIComponent("/en/messages")}`);
  });

  it("goes no second time round when the way in finished a moment ago: the check is shown on this origin, where the verify route works", async () => {
    const shown = await secondFactorBarrier(userRow(), headersAt("/servers/1/2", 5_000));
    expect(shown).not.toBeNull();
    expect((shown as { props: { step: string } }).props.step).toBe("verify");
  });

  it("an impersonated session is shown its refusal and sent nowhere", async () => {
    // an impersonated session never has a chat cookie (/chat-enter refuses it), so on the chat origin there is no such session; the main origin's page shows it
    state.impersonated = true;
    const shown = await secondFactorBarrier(userRow(), new Headers({ host: MAIN_HOST }));
    expect((shown as { props: { impersonated: boolean } }).props.impersonated).toBe(true);
  });

  it("on the main origin the check stays in the page", async () => {
    const shown = await secondFactorBarrier(userRow(), new Headers({ host: MAIN_HOST }));
    expect((shown as { props: { step: string } }).props.step).toBe("verify");
  });

  it("no loop: gate verify -> way in -> main gate (verify) -> screen -> factor shown -> /chat-enter -> ticket -> chat proof -> gate ok", async () => {
    // 1. the chat page's gate says verify and starts the way in
    const first = await redirected(() => secondFactorBarrier(userRow(), headersAt("/servers/1", 5 * 60_000)));
    expect(first).toBe(`${CHAT}/chat-start?to=%2Fservers%2F1`);
    // 2. the main origin's gate says verify too: the screen, with the way back
    const { nonce, second } = await toMain("", "/servers/1");
    const screen = new URL(second.headers.get("location")!);
    const back = enterReturn(screen.search)!;
    expect(back).toMatch(/^\/chat-enter\?/);
    // 3. the person shows the factor there (the verify route writes the proof) and the screen goes back to /chat-enter
    const again = await enter(get(`${MAIN}${back}`, MAIN_HOST, mainProof()));
    const to = new URL(again.headers.get("location")!);
    expect(to.origin).toBe(CHAT);
    // 4. the chat origin turns the ticket into a session and a proof, and its gate says ok
    const last = await exchange(get(to.toString(), CHAT_HOST, `thecord_enter=${nonce}`));
    expect(last.headers.get("location")).toBe(`${CHAT}/servers/1`);
    expect((await secondFactorGate(PERSON, chatHeaders(last))).step).toBe("ok");
  });
});

describe("passkeys and the verify route on the chat origin", () => {
  const MAIN_RP = "thecord.konradsystems.se";
  const env = (extra: Record<string, string | undefined> = {}) => ({ NODE_ENV: "production", E2EE_ENABLED: "true", CHAT_ORIGIN: CHAT, ...extra });

  it("lists the chat origin among the origins a passkey may sign for, with the relying party id unchanged", () => {
    const rp = relyingParty(env());
    expect(rp.id).toBe(MAIN_RP);
    expect(rp.origins).toEqual([MAIN, CHAT]);
    // also when the deployment lists its origins by hand and forgot the chat one
    expect(relyingParty(env({ WEBAUTHN_ORIGINS: MAIN })).origins).toEqual([MAIN, CHAT]);
    expect(relyingParty(env({ WEBAUTHN_ORIGINS: `${MAIN}, ${CHAT}` })).origins).toEqual([MAIN, CHAT]);
  });

  it("lists nothing new with the split off", () => {
    expect(relyingParty(env({ E2EE_ENABLED: "false" })).origins).toEqual([MAIN]);
    expect(relyingParty(env({ CHAT_ORIGIN: undefined })).origins).toEqual([MAIN]);
  });

  it("accepts a passkey made on the main origin when it is used on the chat origin (rpId is the main host's), and a wrong origin still fails", () => {
    const rp = relyingParty(env());
    const device = new FakeAuthenticator({ rpId: MAIN_RP, origin: MAIN });
    const registration = newChallenge();
    const stored = verifyRegistration(device.create(registration), { challenge: registration, origins: rp.origins, rpId: rp.id });
    const challenge = newChallenge();
    const fromChat = device.get(challenge, { origin: CHAT });
    expect(verifyAssertion(fromChat, { publicKey: stored.publicKey, counter: stored.counter }, { challenge, origins: rp.origins, rpId: rp.id }).counter).toBe(1);
    // with the split off the chat origin is not one of them
    const off = relyingParty(env({ E2EE_ENABLED: "false" }));
    const again = newChallenge();
    expect(() => verifyAssertion(device.get(again, { origin: CHAT }), { publicKey: stored.publicKey, counter: 1 }, { challenge: again, origins: off.origins, rpId: off.id })).toThrow(/origin/i);
    const third = newChallenge();
    expect(() => verifyAssertion(device.get(third, { origin: "https://evil.example" }), { publicKey: stored.publicKey, counter: 1 }, { challenge: third, origins: rp.origins, rpId: rp.id })).toThrow(/origin/i);
  });
});
