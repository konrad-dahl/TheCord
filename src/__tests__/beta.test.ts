// @vitest-environment node
// The closed beta's rules (src/lib/beta.ts): which values close it, who is a tester, and what the user store does for a stranger.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BetaClosedError, callerKey, isBetaClosed, isBetaRefused, isTesterEmail, validateCallerKey } from "@/lib/beta";
import { createHash, createHmac } from "node:crypto";

const create = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn());
const transaction = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { user: { create, update, findUnique: vi.fn(), findFirst: vi.fn() }, $transaction: transaction } }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ createClerkAuth: () => ({}) }));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => ({}) }));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { linkOrOrphan, userStore } from "@/lib/auth";

const env = (over: Record<string, string>) => ({ BETA_CLOSED: "true", ...over });

describe("BETA_CLOSED", () => {
  it.each([undefined, "", "  ", "false", "FALSE", "0", "no", "off"])("leaves the app open when it is %j", (value) => {
    expect(isBetaClosed({ BETA_CLOSED: value })).toBe(false);
  });
  it.each(["true", "TRUE", " true ", "1", "yes", "on", "tru"])("closes it when it is %j (a typo closes, never opens)", (value) => {
    expect(isBetaClosed({ BETA_CLOSED: value })).toBe(true);
  });
});

describe("who is a tester", () => {
  const lists = { TESTER_EMAILS: "anna@example.se, Bo@Example.SE;carl@example.se\nDora@example.se", TESTER_DOMAINS: "konradsystems.se @Testers.example" };

  it("matches an address exactly, in any case, whatever way the list is separated", () => {
    for (const email of ["anna@example.se", "ANNA@EXAMPLE.SE", "bo@example.se", "carl@example.se", "dora@example.se", " anna@example.se "]) {
      expect(isTesterEmail(email, lists), email).toBe(true);
    }
  });

  it("matches a domain exactly, in any case, with or without a leading @ in the list", () => {
    for (const email of ["x@konradsystems.se", "X@KonradSystems.SE", "y@testers.example"]) expect(isTesterEmail(email, lists), email).toBe(true);
  });

  it("is not fooled by a lookalike: another local part, a subdomain, a longer domain, a second @", () => {
    for (const email of ["anna2@example.se", "xanna@example.se", "anna@example.se.evil.test", "x@mail.konradsystems.se", "x@konradsystems.se.evil.test", "x@evilkonradsystems.se", "anna@example.se@evil.test", "x@konradsystems.se@evil.test", "konradsystems.se", "@konradsystems.se", "x@", ""]) {
      expect(isTesterEmail(email, lists), email).toBe(false);
    }
    expect(isTesterEmail(null, lists)).toBe(false);
    expect(isTesterEmail(undefined, lists)).toBe(false);
  });

  it("lets nobody in when both lists are empty or unset", () => {
    expect(isTesterEmail("anna@example.se", {})).toBe(false);
    expect(isTesterEmail("anna@example.se", { TESTER_EMAILS: "", TESTER_DOMAINS: " , " })).toBe(false);
    expect(isBetaRefused("anna@example.se", env({}))).toBe(true);
  });
});

describe("isBetaRefused", () => {
  it("refuses nobody while the beta is open, whatever the lists say", () => {
    expect(isBetaRefused("stranger@example.test", {})).toBe(false);
    expect(isBetaRefused("stranger@example.test", { BETA_CLOSED: "false", TESTER_EMAILS: "someone@else.test" })).toBe(false);
  });

  it("refuses a stranger and lets a tester through while it is closed", () => {
    const closed = env({ TESTER_EMAILS: "anna@example.se", TESTER_DOMAINS: "konradsystems.se" });
    expect(isBetaRefused("stranger@example.test", closed)).toBe(true);
    expect(isBetaRefused("anna@example.se", closed)).toBe(false);
    expect(isBetaRefused("proof-1@konradsystems.se", closed)).toBe(false);
  });

  it("exempts the demo login of a development process, and a production process has no exemption", () => {
    const demo = env({ NEXT_PUBLIC_AUTH_MODE: "demo", NODE_ENV: "development" });
    expect(isBetaRefused("dev@localhost.local", demo)).toBe(false);
    expect(isBetaRefused("dev@localhost.local", { ...demo, NODE_ENV: "production" })).toBe(true);
    expect(isBetaRefused("dev@localhost.local", env({ NEXT_PUBLIC_AUTH_MODE: "clerk", NODE_ENV: "development" }))).toBe(true);
  });
});

describe("callerKey", () => {
  it("is a hash that holds no address, the same for the same caller and not for another", () => {
    const one = callerKey(new Headers({ "x-forwarded-for": "203.0.113.7" }));
    expect(one).toMatch(/^caller:[0-9a-f]{32}$/);
    expect(one).not.toContain("203");
    expect(callerKey(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBe(one);
    expect(callerKey(new Headers({ "x-forwarded-for": "203.0.113.8" }))).not.toBe(one);
  });

  it("is keyed: the same address gives another key under another server secret, and not the plain SHA-256 an attacker could precompute", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
    const keyA = "a".repeat(40);
    const keyB = "b".repeat(40);
    const one = callerKey(headers, { CALLER_HASH_KEY: keyA });
    expect(one).toBe("caller:" + createHmac("sha256", keyA).update("203.0.113.7").digest("hex").slice(0, 32));
    expect(callerKey(headers, { CALLER_HASH_KEY: keyB })).not.toBe(one);
    expect(one).not.toBe("caller:" + createHash("sha256").update("203.0.113.7").digest("hex").slice(0, 32));
  });

  it("falls back to a fixed development value outside production, and the same address keeps the same key", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
    expect(callerKey(headers, { NODE_ENV: "development" })).toBe(callerKey(headers, { NODE_ENV: "test" }));
    expect(callerKey(headers, {})).toMatch(/^caller:[0-9a-f]{32}$/);
  });

  it("stops a production process that has no secret, or a short one, with a clear error, and takes a good one", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
    expect(() => validateCallerKey({ NODE_ENV: "production" })).toThrow(/CALLER_HASH_KEY is not set/);
    expect(() => validateCallerKey({ NODE_ENV: "production", CALLER_HASH_KEY: "short" })).toThrow(/CALLER_HASH_KEY/);
    expect(() => callerKey(headers, { NODE_ENV: "production" })).toThrow(/CALLER_HASH_KEY/);
    expect(() => validateCallerKey({ NODE_ENV: "production", CALLER_HASH_KEY: "k".repeat(44) })).not.toThrow();
    expect(() => validateCallerKey({ NODE_ENV: "development" })).not.toThrow();
  });

  it("reads the last entry of X-Forwarded-For, the one our own proxy added, so a caller cannot choose its key", () => {
    const behindProxy = callerKey(new Headers({ "x-forwarded-for": "198.51.100.1" }));
    expect(callerKey(new Headers({ "x-forwarded-for": "6.6.6.6, 198.51.100.1" }))).toBe(behindProxy);
  });
});

describe("the user store while the beta is closed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
    // An address is sealed on its way into an account, so the store needs the key
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("BETA_CLOSED", "true");
    vi.stubEnv("TESTER_EMAILS", "anna@example.se");
    vi.stubEnv("TESTER_DOMAINS", "konradsystems.se");
  });

  it("refuses to create an account for a stranger, and writes nothing", async () => {
    await expect(userStore.create({ clerkId: "user_s", email: "stranger@example.test", name: "S" })).rejects.toBeInstanceOf(BetaClosedError);
    expect(create).not.toHaveBeenCalled();
  });

  it("takes a tester by address and one at a listed domain, and writes nothing until they save something", async () => {
    await expect(userStore.create({ clerkId: "user_a", email: "Anna@Example.SE", name: "Anna" })).resolves.toMatchObject({ clerkId: "user_a" });
    await expect(userStore.create({ clerkId: "user_p", email: "proof-1@konradsystems.se", name: null })).resolves.toMatchObject({ name: "proof-1" });
    expect(create).not.toHaveBeenCalled();
  });

  it("does not hand an old account to a stranger, nor make them a new one over a Clerk user's", async () => {
    const row = { id: "u1", clerkId: "user_old", email: "stranger@example.test", name: "S", orphanedAt: null };
    await expect(linkOrOrphan(row as never, "user_new")).rejects.toBeInstanceOf(BetaClosedError);
    expect(update).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it("takes anyone once the beta is open again", async () => {
    vi.stubEnv("BETA_CLOSED", "false");
    await expect(userStore.create({ clerkId: "user_s", email: "stranger@example.test", name: "S" })).resolves.toMatchObject({ clerkId: "user_s" });
  });
});
