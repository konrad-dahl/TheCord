// @vitest-environment node
// The second-factor gate and the ten-minute rule, on the real routes and the real getAcceptedUser. Only the session (Clerk),
// the second-factor tables and the clock are faked; every other table throws if a route touches it, which is how the tests
// know a refusal came before any data was read.
//
//  1. A table walks every route file under src/app/api: each one is on a named list (it reads no person, or it is a
//     route of the factor itself) or it is refused to a person with no proof, with the right `step`.
//  2. The proof is bound to the person and to the Clerk session id, signed, and twelve hours from the last use.
//  3. The destructive routes ask for a proof younger than ten minutes and refuse an impersonated session.
//  4. The pages that read the signed-in person put the check in front of themselves.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signProof, type Proof } from "@/lib/second-factor/proof";
import { TERMS_VERSION } from "@/lib/terms";

const session = vi.hoisted(() => ({
  person: null as Record<string, unknown> | null,
  sid: "sess_1" as string | null,
  act: null as unknown,
  written: [] as string[],
  /** The headers of the request being handled: what Next's headers() gives a route that reads them from there. */
  headers: new Headers(),
}));

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({
  headers: async () => session.headers,
  cookies: async () => ({ set: (_name: string, value: string) => void session.written.push(value) }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ sessionId: session.sid, sessionClaims: session.act ? { act: session.act } : {} }),
}));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  createClerkAuth: () => ({ getAppUser: async () => session.person, health: async () => ({ ok: true, mode: "clerk" }) }),
  deleteClerkUser: vi.fn(),
}));
// The upload routes are outside the proxy: they read the session token from the request. Here a token is the JSON of its claims.
vi.mock("@konrad-dahl/clerk-kit/node", () => ({
  createNodeAuth: () => ({ authenticate: async () => session.person }),
  bearerToken: () => null,
  cookieValue: (headers: Headers, name: string) => {
    for (const part of (headers.get("cookie") ?? "").split(";")) if (part.trim().startsWith(`${name}=`)) return decodeURIComponent(part.trim().slice(name.length + 1));
    return null;
  },
  readConfig: () => ({ frontendApi: "https://clerk.example.test", allowedOrigins: [] }),
  remoteKeys: () => ({}),
  verifySessionToken: async (token: string) => {
    const claims = JSON.parse(token) as { sid: string; act?: unknown };
    return { sub: "user_1", sid: claims.sid, azp: null, claims };
  },
}));
vi.mock("@/lib/prisma", async () => {
  const real = (await import("./fake-second-factor-db")).fakeSecondFactorDb();
  return {
    prisma: new Proxy(real as Record<string, unknown>, {
      get(target, key) {
        if (key in target) return target[key as string];
        if (typeof key === "symbol" || key === "then") return undefined;
        // A model the fake does not hold: every call on it rejects, so a route that starts several reads at once
        // (Promise.all) handles each of them and none is left unhandled
        const touched = () => Promise.reject(new Error(`data touched: prisma.${String(key)}`));
        return new Proxy(touched, { get: (_model, method) => (typeof method === "symbol" || method === "then" ? undefined : touched) });
      },
    }),
  };
});

import { prisma } from "@/lib/prisma";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = prisma as any;
const API = join(__dirname, "../app/api");
const NOW = new Date("2026-12-15T12:00:00Z").getTime();
const MIN = 60_000;

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? routeFiles(join(dir, entry.name)) : entry.name === "route.ts" ? [join(dir, entry.name)] : [],
  );
}
const routes = routeFiles(API)
  .map((file) => ({ file, path: "/api/" + relative(API, join(file, "..")).split(sep).join("/") }))
  .sort((a, b) => a.path.localeCompare(b.path));

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Entry = { name: string; path: string; method: string; handler: Handler };

const entries: Entry[] = [];
for (const { file, path } of routes) {
  const mod = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
  for (const method of METHODS) if (method in mod) entries.push({ name: `${method} ${path}`, path, method, handler: mod[method] as Handler });
}

/** The routes that stay out of the table, with the reason. Everything else is refused to a session with no proof. */
const NOT_GATED: Record<string, string> = {
  "/api/health": "reads no person",
  "/api/waitlist": "reads no person: the closed beta's newsletter sign-up is open to anyone",
  "/api/voice/webhook": "reads no person: the media server calls it, and it is refused unless the call is signed with the API secret",
  "/api/user/second-factor/verify": "gives the proof (getFactorUser, unproven)",
  "/api/user/second-factor/totp/setup": "the factor's own gate (getFactorUser)",
  "/api/user/second-factor/totp/confirm": "the factor's own gate (getFactorUser)",
  "/api/user/second-factor/totp/disable": "the factor's own gate (getFactorUser)",
  "/api/user/second-factor/backup-codes": "the factor's own gate (getFactorUser)",
  "/api/user/second-factor/passkeys/register/options": "the factor's own gate (getFactorUser)",
  "/api/user/second-factor/passkeys/register/verify": "the factor's own gate (getFactorUser)",
  "/api/user/second-factor/passkeys/authenticate/options": "gives the proof (getFactorUser, unproven)",
  "/api/user/second-factor/passkeys/[id]": "the factor's own gate (getFactorUser)",
  // The chat client's screens answer a session with no proof in the body (kind: "factorNeeded") and read no data of the screen
  // before that; src/__tests__/chat-page-data.test.ts holds the same table for them
  "/api/chat/me": "tells the client where the person stands with the factor (getChatPageUser)",
  "/api/chat/servers": "answers kind factorNeeded before any data (getChatPageUser)",
  "/api/chat/servers/[id]": "answers kind factorNeeded before any data (getChatPageUser)",
  "/api/chat/servers/[id]/channels/[channelId]": "answers kind factorNeeded before any data (getChatPageUser)",
  "/api/chat/servers/[id]/settings": "answers kind factorNeeded before any data (getChatPageUser)",
  "/api/chat/servers/[id]/reports": "answers kind factorNeeded before any data (getChatPageUser)",
  "/api/chat/conversations": "answers kind factorNeeded before any data (getChatPageUser)",
  "/api/chat/conversations/[id]": "answers kind factorNeeded before any data (getChatPageUser)",
};
const gated = entries.filter((e) => !(e.path in NOT_GATED));

const params = (path: string) => Object.fromEntries([...path.matchAll(/\[(\w+)\]/g)].map((m) => [m[1], "x"]));
const urlFor = (path: string) => "http://localhost:3000" + path.replace(/\[\w+\]/g, "x");

const person = (id = "u-1") => ({ id, clerkId: `user_${id}`, email: `${id}@example.test`, name: "Anna", termsVersion: TERMS_VERSION, termsAcceptedAt: new Date(NOW) });

/** A cookie header as the browser sends it: the proof, and the session token the upload routes read. */
function cookieHeader(proof: Proof | string | null, sid = session.sid): string {
  const parts: string[] = [];
  if (proof) parts.push(`thecord_2fa=${typeof proof === "string" ? proof : signProof(proof)}`);
  parts.push(`__session=${encodeURIComponent(JSON.stringify({ sid, ...(session.act ? { act: session.act } : {}) }))}`);
  return parts.join("; ");
}
const proofOf = (overrides: Partial<Proof> = {}): Proof => ({ userId: "u-1", sessionId: "sess_1", verifiedAt: NOW, renewedAt: NOW, ...overrides });

function requestFor({ path, method }: Entry, cookie: string | null): NextRequest {
  return new NextRequest(urlFor(path), {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: method === "GET" ? undefined : "{}",
  });
}

type Outcome = { status: number; body: Record<string, unknown>; threw: string | null };
async function run(entry: Entry, cookie: string | null): Promise<Outcome> {
  try {
    const request = requestFor(entry, cookie);
    session.headers = request.headers;
    const response = await entry.handler(request, { params: Promise.resolve(params(entry.path)) });
    // a stream is not read to its end: its status and headers are what the test needs
    const isJson = response.headers.get("content-type")?.includes("application/json");
    const body = isJson ? ((await response.json().catch(() => ({}))) as Record<string, unknown>) : {};
    if (!isJson) await response.body?.cancel();
    return { status: response.status, body, threw: null };
  } catch (error) {
    return { status: 0, body: {}, threw: error instanceof Error ? error.message : String(error) };
  }
}

const reachedData = (outcome: Outcome) => outcome.threw?.startsWith("data touched") === true || (outcome.status !== 403 && outcome.status !== 0);
const refusedBy = (outcome: Outcome, error: string) => outcome.status === 403 && outcome.body.error === error;

function giveFactor(userId = "u-1") {
  db.twoFactor.rows.push({ userId, secret: "v1.x.y.z", confirmedAt: new Date(NOW), lastUsedStep: null, failedAttempts: 0, lockedUntil: null });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 5).toString("base64"));
  vi.stubEnv("AUTH_ALLOWED_ORIGINS", "http://localhost:3000");
  session.person = person();
  session.sid = "sess_1";
  session.act = null;
  session.written = [];
  for (const table of ["twoFactor", "twoFactorBackupCode", "passkey", "webauthnChallenge"]) db[table].rows = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("every route under src/app/api", () => {
  it("is found, and each one is either gated by the table below or named on the list of the ones that are not", () => {
    expect(routes.length).toBeGreaterThan(40);
    expect(gated.length).toBeGreaterThan(40);
    for (const name of Object.keys(NOT_GATED)) expect(routes.map((r) => r.path), name).toContain(name);
  });

  it("reads its person through a gate that includes the second factor, in source", () => {
    for (const { file, path } of routes) {
      const source = readFileSync(file, "utf8");
      if (path === "/api/health" || path === "/api/waitlist" || path === "/api/voice/webhook") {
        expect(source, path).not.toMatch(/get(Accepted|Verified|Factor|Authenticated)User\(/);
      } else if (path.startsWith("/api/chat/")) {
        expect(source, path).toMatch(/await getChatPageUser\(/);
        expect(source, path).not.toMatch(/getAuthenticatedUser\(/);
      } else if (path.startsWith("/api/user/second-factor/")) {
        expect(source, path).toMatch(/getFactorUser\(/);
        expect(source, path).not.toMatch(/getAuthenticatedUser\(/);
      } else {
        expect(source, path).toMatch(/await get(Accepted|Verified)User\(/);
        expect(source, path).not.toMatch(/getAuthenticatedUser\(/);
      }
    }
  });
});

describe("a signed-in person whose session has not shown the second factor", () => {
  it.each(gated.map((e) => [e.name, e] as const))("%s: no factor yet is 403 second_factor_required, step enrol, before any data", async (_name, entry) => {
    const outcome = await run(entry, cookieHeader(null));
    expect(outcome.threw).toBeNull();
    expect(outcome.status).toBe(403);
    expect(outcome.body).toEqual({ error: "second_factor_required", step: "enrol" });
  });

  it.each(gated.map((e) => [e.name, e] as const))("%s: a factor but no proof is step verify", async (_name, entry) => {
    giveFactor();
    const outcome = await run(entry, cookieHeader(null));
    expect(outcome.threw).toBeNull();
    expect(outcome.body).toEqual({ error: "second_factor_required", step: "verify" });
    expect(outcome.status).toBe(403);
  });

  it.each(gated.map((e) => [e.name, e] as const))("%s: a proof for another Clerk session does not count", async (_name, entry) => {
    giveFactor();
    const outcome = await run(entry, cookieHeader(proofOf({ sessionId: "sess_OTHER" })));
    expect(outcome.body).toEqual({ error: "second_factor_required", step: "verify" });
  });

  it.each(gated.map((e) => [e.name, e] as const))("%s: a proof of another person does not count", async (_name, entry) => {
    giveFactor();
    const outcome = await run(entry, cookieHeader(proofOf({ userId: "u-2" })));
    expect(outcome.body).toEqual({ error: "second_factor_required", step: "verify" });
  });

  it.each(gated.map((e) => [e.name, e] as const))("%s: a session with an act claim is refused, proof or not", async (_name, entry) => {
    giveFactor();
    session.act = { sub: "user_support" };
    const outcome = await run(entry, cookieHeader(proofOf()));
    expect(outcome.threw).toBeNull();
    expect(refusedBy(outcome, "impersonation_refused")).toBe(true);
  });
});

describe("a session with a valid proof", () => {
  it.each(gated.map((e) => [e.name, e] as const))("%s gets past the gate (to the data, which this test does not give it)", async (_name, entry) => {
    giveFactor();
    const outcome = await run(entry, cookieHeader(proofOf()));
    expect(reachedData(outcome), JSON.stringify(outcome)).toBe(true);
    expect(outcome.body.error).not.toBe("second_factor_required");
  });

  it("is let through by a person with only a passkey as well", async () => {
    db.passkey.rows.push({ id: "p1", userId: "u-1", credentialId: "c1" });
    const entry = gated.find((e) => e.name === "GET /api/servers/[id]/channels")!;
    expect(reachedData(await run(entry, cookieHeader(proofOf())))).toBe(true);
    expect((await run(entry, cookieHeader(null))).body).toEqual({ error: "second_factor_required", step: "verify" });
  });

  it("is refused at once when the person has removed their last factor, whatever cookie the session holds", async () => {
    const entry = gated.find((e) => e.name === "GET /api/servers/[id]/channels")!;
    expect((await run(entry, cookieHeader(proofOf()))).body).toEqual({ error: "second_factor_required", step: "enrol" });
  });
});

describe("the proof cookie", () => {
  const entry = () => gated.find((e) => e.name === "GET /api/servers/[id]/channels")!;
  const verdict = async (cookie: string | null) => ((await run(entry(), cookie)).body.error === "second_factor_required" ? "refused" : "through");

  beforeEach(() => giveFactor());

  it("is refused when it is not signed by us, has been changed, or is not a proof at all", async () => {
    const good = signProof(proofOf());
    const [body, signature] = good.split(".");
    expect(await verdict(cookieHeader(good))).toBe("through");
    const edited = Buffer.from(JSON.stringify([1, "u-1", "sess_1", NOW, NOW + 1])).toString("base64url");
    expect(await verdict(cookieHeader(`${edited}.${signature}`))).toBe("refused");
    expect(await verdict(cookieHeader(`${body}.${signature.slice(0, -2)}AA`))).toBe("refused");
    expect(await verdict(cookieHeader(body))).toBe("refused");
    expect(await verdict(cookieHeader(`${good}.extra`))).toBe("refused");
    expect(await verdict(cookieHeader("garbage"))).toBe("refused");
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 6).toString("base64"));
    expect(await verdict(cookieHeader(good))).toBe("refused");
  });

  it("lasts twelve hours from its last renewal, and not a moment more", async () => {
    expect(await verdict(cookieHeader(proofOf({ renewedAt: NOW - (12 * 60 * MIN - 1000) })))).toBe("through");
    expect(await verdict(cookieHeader(proofOf({ renewedAt: NOW - 12 * 60 * MIN })))).toBe("refused");
  });

  it("is refused when it claims a time in the future", async () => {
    expect(await verdict(cookieHeader(proofOf({ verifiedAt: NOW + 10 * MIN })))).toBe("refused");
    expect(await verdict(cookieHeader(proofOf({ renewedAt: NOW + 10 * MIN })))).toBe("refused");
  });

  it("is renewed by a route that uses it, once it is an hour old, and not before", async () => {
    await run(entry(), cookieHeader(proofOf({ renewedAt: NOW - 30 * MIN })));
    expect(session.written).toEqual([]);
    await run(entry(), cookieHeader(proofOf({ verifiedAt: NOW - 5 * MIN, renewedAt: NOW - 61 * MIN })));
    expect(session.written).toHaveLength(1);
    const [, , , verifiedAt, renewedAt] = JSON.parse(Buffer.from(session.written[0].split(".")[0], "base64url").toString());
    expect(renewedAt).toBe(NOW);
    // renewing the cookie does not make the proof fresher: the time the factor was last shown stays
    expect(verifiedAt).toBe(NOW - 5 * MIN);
  });

  it("is read from the session token on a route outside the proxy, bound to the same session id", async () => {
    const upload = gated.find((e) => e.name === "PUT /api/user/avatar")!;
    const through = await run(upload, cookieHeader(proofOf()));
    expect(reachedData(through), JSON.stringify(through)).toBe(true);
    expect((await run(upload, cookieHeader(proofOf(), "sess_OTHER"))).body).toEqual({ error: "second_factor_required", step: "verify" });
    session.act = { sub: "user_support" };
    expect(refusedBy(await run(upload, cookieHeader(proofOf())), "impersonation_refused")).toBe(true);
  });
});

describe("a process with no application key", () => {
  it("answers 503 on a gated route and lets nothing through", async () => {
    giveFactor();
    const cookie = cookieHeader(proofOf());
    vi.stubEnv("TWO_FACTOR_KEY", "");
    const outcome = await run(gated.find((e) => e.name === "GET /api/servers/[id]/channels")!, cookie);
    expect(outcome).toMatchObject({ status: 503, body: { error: "second_factor_unavailable" } });
  });
});

describe("the streams", () => {
  const streams = gated.filter((e) => e.path.endsWith("/stream"));

  it("are two, and both refuse a session with no proof and open for one with it", () => {
    expect(streams.map((e) => e.path).sort()).toEqual(["/api/me/stream", "/api/servers/[id]/stream"]);
  });

  it.each(streams.map((e) => [e.name, e] as const))("%s is refused without a proof", async (_name, entry) => {
    giveFactor();
    const outcome = await run(entry, cookieHeader(null));
    expect(outcome).toMatchObject({ status: 403, body: { error: "second_factor_required", step: "verify" } });
  });
});

describe("the demo login", () => {
  it("is let through without a proof in development, and is asked for one in production", async () => {
    const entry = gated.find((e) => e.name === "GET /api/servers/[id]/channels")!;
    vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "demo");
    expect((await run(entry, cookieHeader(null))).body.error).not.toBe("second_factor_required");
    vi.stubEnv("NODE_ENV", "production");
    expect((await run(entry, cookieHeader(null))).body).toEqual({ error: "second_factor_required", step: "enrol" });
    giveFactor();
    expect((await run(entry, cookieHeader(null))).body).toEqual({ error: "second_factor_required", step: "verify" });
    expect(reachedData(await run(entry, cookieHeader(proofOf({ sessionId: "demo:user_u-1" }))))).toBe(true);
  });
});

// ---- the ten-minute rule --------------------------------------------------------------------------------------------

const destructive: [string, string][] = [
  ["delete account", "DELETE /api/user/delete"],
  ["delete my data", "DELETE /api/user/data"],
  ["export my data", "GET /api/user/export"],
  ["transfer a server", "POST /api/servers/[id]/transfer"],
  ["delete a server", "DELETE /api/servers/[id]"],
  ["regenerate an invite", "POST /api/servers/[id]/invite/regenerate"],
  ["change a role", "PATCH /api/servers/[id]/members/[memberId]"],
  ["ban a member", "POST /api/servers/[id]/members/[memberId]/ban"],
  ["remove a passkey", "DELETE /api/user/second-factor/passkeys/[id]"],
];
const destructiveEntries = destructive.map(([label, name]) => {
  const entry = entries.find((e) => e.name === name);
  if (!entry) throw new Error(`no route ${name}`);
  return [label, entry] as const;
});

describe("the destructive routes and the data export ask for a proof younger than ten minutes", () => {
  beforeEach(() => giveFactor());

  it.each(destructiveEntries)("%s: a stale proof is 403 reverification_required, before any data", async (_label, entry) => {
    const outcome = await run(entry, cookieHeader(proofOf({ verifiedAt: NOW - 10 * MIN - 1000 })));
    expect(outcome.threw).toBeNull();
    expect(outcome).toMatchObject({ status: 403, body: { error: "reverification_required" } });
  });

  it.each(destructiveEntries)("%s: ten minutes exactly is stale, one second less is fresh", async (_label, entry) => {
    expect(refusedBy(await run(entry, cookieHeader(proofOf({ verifiedAt: NOW - 10 * MIN }))), "reverification_required")).toBe(true);
    const fresh = await run(entry, cookieHeader(proofOf({ verifiedAt: NOW - 10 * MIN + 1000 })));
    expect(fresh.body.error).not.toBe("reverification_required");
  });

  it.each(destructiveEntries)("%s: a renewed cookie does not make a stale proof fresh", async (_label, entry) => {
    const outcome = await run(entry, cookieHeader(proofOf({ verifiedAt: NOW - 3 * 60 * MIN, renewedAt: NOW })));
    expect(refusedBy(outcome, "reverification_required")).toBe(true);
  });

  it.each(destructiveEntries)("%s: a fresh proof gets through to the data", async (_label, entry) => {
    const outcome = await run(entry, cookieHeader(proofOf()));
    expect(reachedData(outcome), JSON.stringify(outcome)).toBe(true);
    expect(outcome.body.error).not.toBe("reverification_required");
  });

  it.each(destructiveEntries)("%s: a session with an act claim is refused", async (_label, entry) => {
    session.act = { sub: "user_support" };
    const outcome = await run(entry, cookieHeader(proofOf()));
    expect(refusedBy(outcome, "impersonation_refused")).toBe(true);
  });

  it("covers the routes the card names, and no route outside the list answers reverification_required", async () => {
    const named = new Set(destructiveEntries.map(([, e]) => e.name));
    const others = gated.filter((e) => !named.has(e.name));
    for (const entry of others.slice(0, 12)) {
      const outcome = await run(entry, cookieHeader(proofOf({ verifiedAt: NOW - 60 * MIN })));
      expect(outcome.body.error, entry.name).not.toBe("reverification_required");
    }
  });

  it("is the code in the body, not the proof, that turns the app off and makes new backup codes", () => {
    for (const name of ["totp/disable", "backup-codes"]) {
      const source = readFileSync(join(API, "user/second-factor", name, "route.ts"), "utf8");
      expect(source, name).toMatch(/checkCode\(/);
      expect(source, name).toMatch(/codeSchema/);
    }
  });
});

// ---- the pages -------------------------------------------------------------------------------------------------------

describe("the pages", () => {
  const pagesDir = join(__dirname, "../site/pages");
  const files = readdirSync(pagesDir).filter((name) => name.endsWith("Page.tsx"));
  /** Pages that read the person and are open to a visitor as well: they show no data of the person. */
  const open = new Set(["HomePage.tsx", "AboutPage.tsx", "TermsPage.tsx", "PrivacyPage.tsx", "GuidelinesPage.tsx", "AccessibilityPage.tsx", "ReportPage.tsx", "SignInPage.tsx"]);

  it("finds the pages", () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files).toContain("SettingsPage.tsx");
  });

  it("puts the second-factor check in front of every page that reads the person, before the terms", () => {
    for (const name of files) {
      const source = readFileSync(join(pagesDir, name), "utf8");
      if (!/get(AuthenticatedUser|SessionState)\(/.test(source) || open.has(name)) continue;
      const barrier = source.indexOf("secondFactorBarrier(");
      expect(barrier, `${name} reads the signed-in person and must call secondFactorBarrier`).toBeGreaterThan(-1);
      const terms = source.indexOf("hasAcceptedTerms(user)");
      if (terms > -1) expect(barrier, `${name}: the second factor comes before the terms`).toBeLessThan(terms);
    }
  });

  it("keeps the pages that read the person and are not checked on a list that is short and named", () => {
    const unchecked = files.filter((name) => /get(AuthenticatedUser|SessionState)\(/.test(readFileSync(join(pagesDir, name), "utf8")) && !/secondFactorBarrier\(/.test(readFileSync(join(pagesDir, name), "utf8")));
    expect(unchecked.sort()).toEqual(["AboutPage.tsx", "HomePage.tsx", "SignInPage.tsx"]);
  });

  it("keeps the join-by-invite route behind the check", () => {
    const source = readFileSync(join(__dirname, "../app/api/servers/join/route.ts"), "utf8");
    expect(source).toMatch(/getAcceptedUser\(/);
    expect(source.indexOf("getAcceptedUser(")).toBeLessThan(source.indexOf("redeemInvite(user.id"));
  });
});

// ---- the closed beta ---------------------------------------------------------------------------------------------------

// BETA_CLOSED (src/lib/beta.ts) comes before the second factor: a signed-in person who is not a tester is 403 beta_closed on every
// route but the ones below, whatever their factor and proof, and nothing of the data is read. Every route of the table above is
// walked, and the ones the table leaves out because they are the factor's own are walked too.
describe("the closed beta", () => {
  // The routes that read no person have no tester to turn away (the media server's webhook proves itself by its signature)
  const readsAPerson = entries.filter((e) => e.path !== "/api/health" && e.path !== "/api/waitlist" && e.path !== "/api/voice/webhook");
  /** What stays open to a person who has an account and is off the list: their data, and the second factor it asks for. */
  const OWN_DATA = [
    "DELETE /api/user/data",
    "DELETE /api/user/delete",
    "GET /api/user/export",
    "POST /api/user/second-factor/passkeys/authenticate/options",
    "POST /api/user/second-factor/passkeys/register/options",
    "POST /api/user/second-factor/passkeys/register/verify",
    "POST /api/user/second-factor/totp/confirm",
    "POST /api/user/second-factor/totp/setup",
    "POST /api/user/second-factor/verify",
  ];
  const ownData = readsAPerson.filter((e) => OWN_DATA.includes(e.name));
  const everyRoute = readsAPerson.filter((e) => !OWN_DATA.includes(e.name));
  const gatedForTesters = gated.filter((e) => !OWN_DATA.includes(e.name));
  const asPerson = (email: string) => {
    session.person = { ...person(), email };
  };

  beforeEach(() => {
    vi.stubEnv("BETA_CLOSED", "true");
    vi.stubEnv("TESTER_EMAILS", "tester@example.test");
    vi.stubEnv("TESTER_DOMAINS", "konradsystems.se");
    asPerson("stranger@example.test");
  });

  it("walks every route, the factor's own and the uploads included", () => {
    expect(ownData.map((e) => e.name).sort()).toEqual([...OWN_DATA].sort());
    expect(everyRoute.length).toBeGreaterThan(gatedForTesters.length);
    expect(everyRoute.map((e) => e.path)).toEqual(expect.arrayContaining(["/api/user/avatar", "/api/user/second-factor/totp/disable", "/api/me/stream", "/api/servers/[id]/stream"]));
  });

  it.each(ownData.map((e) => [e.name, e] as const))("%s: a person off the list who has an account is not turned away", async (_name, entry) => {
    const outcome = await run(entry, cookieHeader(null));
    expect(outcome.body.error).not.toBe("beta_closed");
  });

  it.each(ownData.filter((e) => e.path in NOT_GATED === false).map((e) => [e.name, e] as const))("%s: a person off the list still has to show the second factor", async (_name, entry) => {
    giveFactor();
    expect((await run(entry, cookieHeader(null))).body).toEqual({ error: "second_factor_required", step: "verify" });
  });

  it.each(everyRoute.map((e) => [e.name, e] as const))("%s: a person who is not a tester is 403 beta_closed, before any data", async (_name, entry) => {
    const outcome = await run(entry, cookieHeader(null));
    expect(outcome.threw).toBeNull();
    expect(outcome.status).toBe(403);
    expect(outcome.body).toEqual({ error: "beta_closed" });
  });

  it.each(everyRoute.map((e) => [e.name, e] as const))("%s: a stranger with a factor and a valid proof is refused all the same", async (_name, entry) => {
    giveFactor();
    const outcome = await run(entry, cookieHeader(proofOf()));
    expect(outcome.threw).toBeNull();
    expect(outcome.body).toEqual({ error: "beta_closed" });
    expect(outcome.status).toBe(403);
  });

  it.each(gatedForTesters.map((e) => [e.name, e] as const))("%s: a tester by address, in any case, is let on to the second factor", async (_name, entry) => {
    asPerson("Tester@EXAMPLE.test");
    const outcome = await run(entry, cookieHeader(null));
    expect(outcome.body).toEqual({ error: "second_factor_required", step: "enrol" });
  });

  it.each(gatedForTesters.map((e) => [e.name, e] as const))("%s: a tester by domain, in any case, is let on to the data with a proof", async (_name, entry) => {
    asPerson("proof-1@KonradSystems.SE");
    giveFactor();
    const outcome = await run(entry, cookieHeader(proofOf()));
    expect(outcome.body.error).not.toBe("beta_closed");
    expect(reachedData(outcome), JSON.stringify(outcome)).toBe(true);
  });

  it("is not opened by a lookalike address or domain", async () => {
    const entry = gated.find((e) => e.name === "GET /api/servers/[id]/channels")!;
    for (const email of ["tester@example.test.evil.example", "xtester@example.test", "a@mail.konradsystems.se", "a@konradsystems.se.evil.example", "a@evil.example@konradsystems.se"]) {
      asPerson(email);
      expect((await run(entry, cookieHeader(null))).body, email).toEqual({ error: "beta_closed" });
    }
  });

  it("lets nobody in when both lists are empty", async () => {
    vi.stubEnv("TESTER_EMAILS", "");
    vi.stubEnv("TESTER_DOMAINS", "");
    asPerson("tester@example.test");
    for (const entry of everyRoute.slice(0, 20)) expect((await run(entry, cookieHeader(null))).body, entry.name).toEqual({ error: "beta_closed" });
  });

  it("answers a visitor with no session as it always did, and not beta_closed", async () => {
    session.person = null;
    const entry = gated.find((e) => e.name === "GET /api/servers/[id]/channels")!;
    const outcome = await run(entry, cookieHeader(null));
    expect(outcome.status).toBe(401);
    expect(outcome.body.error).not.toBe("beta_closed");
  });

  it.each([undefined, "", "false"])("changes nothing when BETA_CLOSED is %j: a stranger gets the second-factor step as before", async (value) => {
    vi.stubEnv("BETA_CLOSED", value ?? "");
    const entry = gated.find((e) => e.name === "GET /api/servers/[id]/channels")!;
    expect((await run(entry, cookieHeader(null))).body).toEqual({ error: "second_factor_required", step: "enrol" });
    giveFactor();
    expect(reachedData(await run(entry, cookieHeader(proofOf())))).toBe(true);
  });

  it("exempts the demo login in development only", async () => {
    const entry = gated.find((e) => e.name === "GET /api/servers/[id]/channels")!;
    vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "demo");
    expect((await run(entry, cookieHeader(null))).body.error).not.toBe("beta_closed");
    vi.stubEnv("NODE_ENV", "production");
    expect((await run(entry, cookieHeader(null))).body).toEqual({ error: "beta_closed" });
  });
});

// ---- a suspended account ------------------------------------------------------------------------------------------------

// A suspension (src/lib/suspension.ts) comes before everything else: the person is 403 account_suspended on every route but the ones
// that hand them their data, whatever factor and proof they hold, and nothing of the data is read.
describe("a suspended account", () => {
  const readsAPerson = entries.filter((e) => e.path !== "/api/health" && e.path !== "/api/waitlist" && e.path !== "/api/voice/webhook");
  /** What stays open: the person's own data, and the second factor it asks for. */
  const OWN_DATA = [
    "DELETE /api/user/data",
    "DELETE /api/user/delete",
    "GET /api/user/export",
    "POST /api/user/second-factor/passkeys/authenticate/options",
    "POST /api/user/second-factor/passkeys/register/options",
    "POST /api/user/second-factor/passkeys/register/verify",
    "POST /api/user/second-factor/totp/confirm",
    "POST /api/user/second-factor/totp/setup",
    "POST /api/user/second-factor/verify",
  ];
  const ownData = readsAPerson.filter((e) => OWN_DATA.includes(e.name));
  const refused = readsAPerson.filter((e) => !OWN_DATA.includes(e.name));
  const suspend = (until: number | null) => {
    session.person = { ...person(), suspendedAt: new Date(NOW - 60 * MIN), suspendedUntil: until === null ? null : new Date(until), suspensionReason: "Spam" };
  };

  beforeEach(() => {
    giveFactor();
    suspend(null);
  });

  it("is tried on every kind of route: uploads, downloads, streams, a call, push, invites, the chat's screens", () => {
    expect(ownData.map((e) => e.name).sort()).toEqual([...OWN_DATA].sort());
    expect(refused.map((e) => e.name)).toEqual(
      expect.arrayContaining([
        "PUT /api/user/avatar",
        "PUT /api/servers/[id]/icon",
        "POST /api/servers/[id]/channels/[channelId]/attachments",
        "POST /api/conversations/[id]/attachments",
        "GET /api/attachments/[id]",
        "GET /api/pictures/[id]",
        "GET /api/e2ee/blobs/[id]",
        "GET /api/me/stream",
        "GET /api/servers/[id]/stream",
        "POST /api/servers/[id]/channels/[channelId]/voice",
        "PUT /api/e2ee/push",
        "POST /api/invites/preview",
        "POST /api/servers/join",
        "POST /api/e2ee/groups/[groupId]/messages",
        "GET /api/chat/me",
        "POST /api/user/terms",
      ]),
    );
  });

  it.each(refused.map((e) => [e.name, e] as const))("%s: refused with a factor and a valid proof, before any data", async (_name, entry) => {
    const outcome = await run(entry, cookieHeader(proofOf()));
    expect(outcome.threw).toBeNull();
    expect(outcome).toMatchObject({ status: 403, body: { error: "account_suspended" } });
  });

  it.each(refused.map((e) => [e.name, e] as const))("%s: open again once the end has passed, with nothing written", async (_name, entry) => {
    suspend(NOW + 1);
    expect((await run(entry, cookieHeader(proofOf()))).body).toEqual({ error: "account_suspended" });
    suspend(NOW);
    expect((await run(entry, cookieHeader(proofOf()))).body.error).not.toBe("account_suspended");
  });

  it.each(ownData.map((e) => [e.name, e] as const))("%s: open, for the person's own data", async (_name, entry) => {
    expect((await run(entry, cookieHeader(proofOf()))).body.error).not.toBe("account_suspended");
  });

  it.each(ownData.filter((e) => e.path in NOT_GATED === false).map((e) => [e.name, e] as const))("%s: still asks for the second factor", async (_name, entry) => {
    expect((await run(entry, cookieHeader(null))).body).toEqual({ error: "second_factor_required", step: "verify" });
  });

  it("is said before the closed beta, and keeps the way to the data of somebody who is off the list as well", async () => {
    vi.stubEnv("BETA_CLOSED", "true");
    vi.stubEnv("TESTER_EMAILS", "");
    expect((await run(refused[0], cookieHeader(proofOf()))).body).toEqual({ error: "account_suspended" });
    for (const entry of ownData) expect(["beta_closed", "account_suspended"], entry.name).not.toContain((await run(entry, cookieHeader(proofOf()))).body.error);
  });
});
