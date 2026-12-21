// @vitest-environment node
// How a signed-in person crosses to the chat origin (docs/decisions/chat-origin.md, "How the session crosses"): the ticket the
// main origin makes, the cookie the chat origin gives for it, and the Clerk session behind the cookie.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_SESSION_MS,
  LIVE_FOR_MS,
  LIVE_GRACE_MS,
  TICKET_TTL_MS,
  chatSessionOf,
  hashNonce,
  isNonceHash,
  mintTicket,
  newEnterNonce,
  readChatCookie,
  redeemTicket,
  resetLiveSessions,
  resetSpentTickets,
  sessionLive,
  signChatSession,
} from "@/lib/chat-session";
import { setClerkApi, type ClerkSessionAnswer } from "@/lib/clerk-api";

const KEY = Buffer.alloc(32, 7).toString("base64");
const PERSON = { clerkId: "user_1", sessionId: "sess_1" };
const NOW = 1_800_000_000_000;

function fakeClerk(answers: ClerkSessionAnswer["status"][]) {
  const asked: string[] = [];
  setClerkApi({
    getUser: async () => ({ status: "unavailable" }),
    getSession: async (id) => {
      asked.push(id);
      return { status: answers.length > 1 ? answers.shift()! : answers[0] };
    },
  });
  return asked;
}

const withCookie = (value: string) => new Headers({ cookie: `a=b; thecord_chat=${value}; c=d` });

beforeEach(() => {
  vi.stubEnv("TWO_FACTOR_KEY", KEY);
  resetSpentTickets();
  resetLiveSessions();
});
afterEach(() => {
  vi.unstubAllEnvs();
  setClerkApi();
});

describe("the ticket", () => {
  const ticket = () => ({ ...PERSON, nonceHash: newEnterNonce().hash, to: "/servers/1" });

  it("gives back what was put in, once", () => {
    const made = ticket();
    const value = mintTicket(made, NOW);
    expect(redeemTicket(value, NOW + 1000)).toEqual(made);
    expect(redeemTicket(value, NOW + 2000)).toBeNull();
  });

  it("runs out after a minute", () => {
    const value = mintTicket(ticket(), NOW);
    expect(redeemTicket(value, NOW + TICKET_TTL_MS)).toBeNull();
    expect(redeemTicket(mintTicket(ticket(), NOW), NOW + TICKET_TTL_MS - 1)).not.toBeNull();
  });

  it("is refused when it has been changed, signed with another key or cut", () => {
    const value = mintTicket(ticket(), NOW);
    const [body, signature] = value.split(".");
    const forged = Buffer.from(JSON.stringify([1, "user_2", "sess_1", "x", "/servers", NOW + 1000, "id"])).toString("base64url");
    expect(redeemTicket(`${forged}.${signature}`, NOW)).toBeNull();
    expect(redeemTicket(`${body}.`, NOW)).toBeNull();
    expect(redeemTicket(body, NOW)).toBeNull();
    expect(redeemTicket("", NOW)).toBeNull();
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 9).toString("base64"));
    expect(redeemTicket(value, NOW)).toBeNull();
  });

  it("is not a chat cookie, and a chat cookie is not a ticket", () => {
    expect(redeemTicket(signChatSession(PERSON, NOW), NOW)).toBeNull();
    expect(readChatCookie(withCookie(mintTicket(ticket(), NOW)), NOW)).toBeNull();
  });
});

describe("the nonce", () => {
  it("is random, and its hash is what the main origin takes", () => {
    const a = newEnterNonce();
    expect(newEnterNonce().nonce).not.toBe(a.nonce);
    expect(hashNonce(a.nonce)).toBe(a.hash);
    expect(isNonceHash(a.hash)).toBe(true);
    for (const bad of [null, "", "short", `${a.hash}x`, `${a.hash.slice(1)}!`]) expect(isNonceHash(bad), String(bad)).toBe(false);
  });
});

describe("the chat cookie", () => {
  it("names the person and the Clerk session", () => {
    expect(readChatCookie(withCookie(signChatSession(PERSON, NOW)), NOW + 1000)).toEqual(PERSON);
  });

  it("runs out, and is nothing when it was changed or signed with another key", () => {
    const value = signChatSession(PERSON, NOW);
    expect(readChatCookie(withCookie(value), NOW + CHAT_SESSION_MS)).toBeNull();
    const forged = `${Buffer.from(JSON.stringify([1, "user_2", "sess_1", NOW + 1000])).toString("base64url")}.${value.split(".")[1]}`;
    expect(readChatCookie(withCookie(forged), NOW)).toBeNull();
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 9).toString("base64"));
    expect(readChatCookie(withCookie(value), NOW)).toBeNull();
  });

  it("is nobody when there is no cookie or no application key", () => {
    expect(readChatCookie(new Headers(), NOW)).toBeNull();
    const value = signChatSession(PERSON, NOW);
    vi.stubEnv("TWO_FACTOR_KEY", "");
    expect(readChatCookie(withCookie(value), NOW)).toBeNull();
  });
});

describe("the Clerk session behind the cookie", () => {
  const headers = () => withCookie(signChatSession(PERSON, NOW));

  it("asks Clerk's Backend API, and not again for a minute", async () => {
    const asked = fakeClerk(["active"]);
    expect(await chatSessionOf(headers(), NOW + 1)).toEqual(PERSON);
    expect(await chatSessionOf(headers(), NOW + 2 + LIVE_FOR_MS / 2)).toEqual(PERSON);
    expect(asked).toEqual(["sess_1"]);
    expect(await chatSessionOf(headers(), NOW + 2 + LIVE_FOR_MS)).toEqual(PERSON);
    expect(asked).toHaveLength(2);
  });

  it("is nobody once Clerk says the session has ended, and stays so", async () => {
    const asked = fakeClerk(["active", "ended", "active"]);
    expect(await chatSessionOf(headers(), NOW + 1)).toEqual(PERSON);
    expect(await chatSessionOf(headers(), NOW + 1 + LIVE_FOR_MS)).toBeNull();
    expect(await chatSessionOf(headers(), NOW + 5 + LIVE_FOR_MS)).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it("goes on for ten minutes when Clerk does not answer for a session it saw active, and not for one it never saw", async () => {
    fakeClerk(["active", "unavailable"]);
    expect(await chatSessionOf(headers(), NOW + 1)).toEqual(PERSON);
    expect(await chatSessionOf(headers(), NOW + 1 + LIVE_FOR_MS)).toEqual(PERSON);
    expect(await chatSessionOf(headers(), NOW + 1 + LIVE_GRACE_MS)).toBeNull();
    resetLiveSessions();
    expect(await chatSessionOf(headers(), NOW + 2)).toBeNull();
  });

  it("does not ask Clerk for a request with no cookie", async () => {
    const asked = fakeClerk(["active"]);
    expect(await chatSessionOf(new Headers(), NOW)).toBeNull();
    expect(asked).toEqual([]);
    expect(await sessionLive("sess_9", NOW)).toBe("active");
  });
});
