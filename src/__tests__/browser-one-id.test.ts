// @vitest-environment node
// One browser is one id on the main host and the chat host. The proxy runs for real over a small cookie jar that keeps host-only
// and domain cookies apart the way a browser does, and the sign-in sync runs over a fake Clerk and an in-memory table, so the
// tests count what the person is told: the SIGN_IN_NEW_BROWSER events and the mails.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClerkUserState } from "@/lib/clerk-api";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ events: [] as Row[], users: new Map<string, Row>(), seq: 0 }));
const session = vi.hoisted(() => ({ signedIn: true }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    securityEvent: {
      create: async ({ data }: { data: Row }) => void db.events.push({ id: `e${++db.seq}`, createdAt: new Date(), ...data }),
      findFirst: async ({ where }: { where: Row }) => db.events.find((event) => Object.entries(where).every(([k, v]) => event[k] === v)) ?? null,
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => db.users.get(where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(db.users.get(where.id)!, data),
    },
  },
}));
vi.mock("@/lib/session-proxy", () => ({
  createSessionProxy: () => ({
    withMiddleware:
      (handler: (request: NextRequest, event: unknown, session: { signedIn: boolean }) => Response) =>
      async (request: NextRequest) =>
        handler(request, {}, { signedIn: session.signedIn }),
  }),
}));

import { setClerkApi } from "@/lib/clerk-api";
import { setMailClient, type MailMessage } from "@/lib/mail";
import { browserCookieDomain, browserIdFromHeader } from "@/lib/browser-id";
import { recordSecurityChanges, resetSessionSync, syncSession } from "@/lib/session-sync";
import { setMailRetryDelay, settleMail } from "@/lib/security-mail";

const { default: proxy } = await import("@/proxy");
const event = {} as never;
const UA = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";
const MAIN = "thecord.konradsystems.se";
const CHAT = "chat.thecord.konradsystems.se";
const A = "a".repeat(32);
const B = "b".repeat(32);
const C = "c".repeat(32);

/** A browser's cookie jar: a host-only cookie belongs to the host that set it, a cookie with a Domain to that host and every host below it. */
class Jar {
  cookies: Array<{ value: string; host: string; domain: boolean }> = [];
  seed(value: string, host: string, domain = false) {
    this.cookies.push({ value, host, domain });
  }
  header(host: string): string | undefined {
    const sent = this.cookies.filter((c) => (c.domain ? host === c.host || host.endsWith(`.${c.host}`) : host === c.host));
    return sent.length ? sent.map((c) => `tc_browser=${c.value}`).join("; ") : undefined;
  }
  absorb(host: string, response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(";").map((part) => part.trim());
      const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
      if (name !== "tc_browser") continue;
      const domain = attributes.find((a) => /^domain=/i.test(a))?.slice(7).toLowerCase();
      const gone = /^max-age=0$/i.test(attributes.find((a) => /^max-age=/i.test(a)) ?? "");
      const scope = domain ?? host;
      this.cookies = this.cookies.filter((c) => !(c.host === scope && c.domain === (domain !== undefined)));
      if (!gone) this.cookies.push({ value, host: scope, domain: domain !== undefined });
    }
  }
  /** One request to a host: what the proxy forwards as the browser's id, with the answer's cookies kept. */
  async visit(host: string, path = host === CHAT ? "/api/chat/me" : "/") {
    const cookie = this.header(host);
    const response = (await proxy(new NextRequest(`https://${host}${path}`, { headers: cookie ? { cookie, host } : { host } }), event))!;
    this.absorb(host, response);
    return response.headers.get("x-middleware-request-x-tc-browser");
  }
}

const clerkState = (): ClerkUserState => ({ id: "user_1", banned: false, email: "a@example.test", emailVerified: true, name: "A", secondFactor: false, backupCodes: false, passkeys: [] });
let sent: MailMessage[];

/** The sign-in sync of one request that carried this browser id. */
async function signIn(browserId: string | null) {
  resetSessionSync();
  await syncSession(db.users.get("u1") as never, { sessionId: "s1", browserId, userAgent: UA });
  await settleMail();
}
const newBrowserEvents = () => db.events.filter((e) => e.kind === "SIGN_IN_NEW_BROWSER");

beforeEach(async () => {
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.stubEnv("CHAT_ORIGIN", `https://${CHAT}`);
  vi.stubEnv("MAIN_ORIGIN", `https://${MAIN}`);
  vi.stubEnv("NODE_ENV", "production");
  session.signedIn = true;
  db.events.length = 0;
  db.users.clear();
  db.seq = 0;
  db.users.set("u1", { id: "u1", clerkId: "user_1", email: "a@example.test", sealedEmail: "a@example.test", name: "A", orphanedAt: null, securityState: null });
  sent = [];
  setMailRetryDelay(0);
  setMailClient({ send: async (message) => void sent.push(message) });
  setClerkApi({ getUser: async () => ({ status: "found", user: clerkState() }), getSession: async () => ({ status: "active" }) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await recordSecurityChanges(db.users.get("u1") as never, clerkState());
});

afterEach(() => {
  vi.unstubAllEnvs();
  setMailClient();
  vi.restoreAllMocks();
});

describe("one browser, one id on both hosts", () => {
  it("signing in on the main host and then opening the chat host gives one new-browser event and one mail", async () => {
    const jar = new Jar();
    await signIn(await jar.visit(MAIN));
    await signIn(await jar.visit(CHAT));
    await signIn(await jar.visit(MAIN));
    await signIn(await jar.visit(CHAT));
    expect(newBrowserEvents()).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(jar.cookies).toEqual([expect.objectContaining({ host: MAIN, domain: true })]);
  });

  it("carries an old host-only cookie over when the main host is met first", async () => {
    const jar = new Jar();
    jar.seed(A, MAIN);
    await signIn(A); // the person's earlier sign-in, which the log already holds
    expect(await jar.visit(MAIN)).toBe(A);
    expect(await jar.visit(CHAT)).toBe(A);
    expect(await jar.visit(MAIN)).toBe(A);
    expect(jar.cookies).toEqual([expect.objectContaining({ value: A, host: MAIN, domain: true })]);
    await signIn(A);
    expect(newBrowserEvents()).toHaveLength(1);
  });

  it("settles on one id when the chat host is met first by a browser with an old host-only cookie, at the price of one more mail", async () => {
    const jar = new Jar();
    jar.seed(A, MAIN);
    await signIn(A);
    // The chat host cannot see the cookie of the main host, so this browser is new to it
    const fromChat = (await jar.visit(CHAT))!;
    await signIn(fromChat);
    expect(newBrowserEvents()).toHaveLength(2);
    expect(sent).toHaveLength(2);
    // From here both hosts agree, the old cookie is no more than a second copy of one of the two known ids, and nothing more is sent
    const ids = new Set<string | null>();
    for (const host of [MAIN, CHAT, MAIN, CHAT]) {
      const id = await jar.visit(host);
      ids.add(id);
      await signIn(id);
    }
    expect(ids.size).toBe(1);
    expect(jar.cookies).toEqual([expect.objectContaining({ host: MAIN, domain: true })]);
    expect(newBrowserEvents()).toHaveLength(2);
    expect(sent).toHaveLength(2);
  });

  it("converges two ids a browser held on the two hosts onto one, with no further mail", async () => {
    const jar = new Jar();
    jar.seed(A, MAIN);
    jar.seed(B, CHAT);
    await signIn(A);
    await signIn(B); // both are the false mail's and the first one's, so the log knows both
    const mails = sent.length;
    const ids = new Set<string | null>();
    for (const host of [MAIN, CHAT, MAIN, CHAT]) {
      const id = await jar.visit(host);
      ids.add(id);
      await signIn(id);
    }
    expect(ids.size).toBe(1);
    expect(jar.cookies).toHaveLength(1);
    expect(jar.cookies[0]).toMatchObject({ host: MAIN, domain: true });
    expect(sent).toHaveLength(mails);
  });

  it("picks the same id from a host-only and a domain cookie of the same name, whatever the order", () => {
    expect(browserIdFromHeader(`tc_browser=${A}; tc_browser=${B}`).id).toBe(A);
    expect(browserIdFromHeader(`tc_browser=${B}; tc_browser=${A}`).id).toBe(A);
    expect(browserIdFromHeader(`x=1; tc_browser=nope; tc_browser=${C}`)).toEqual({ id: C, fresh: false });
    expect(browserIdFromHeader("x=1").fresh).toBe(true);
  });

  it("a visitor with no session gets no cookie on either host", async () => {
    session.signedIn = false;
    const jar = new Jar();
    expect(await jar.visit(MAIN)).toBeNull();
    expect(await jar.visit(CHAT)).toBeNull();
    expect(jar.cookies).toHaveLength(0);
  });

  it("sets the cookie for the main host with every other property it had", async () => {
    const response = (await proxy(new NextRequest(`https://${CHAT}/api/chat/me`, { headers: { host: CHAT } }), event))!;
    const lines = response.headers.getSetCookie();
    const set = lines.find((line) => /^tc_browser=[0-9a-f]{32};/.test(line))!;
    expect(set).toMatch(new RegExp(`Domain=${MAIN.replaceAll(".", "\\.")}`, "i"));
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/Secure/i);
    expect(set).toMatch(/SameSite=lax/i);
    expect(set).toMatch(/Max-Age=34560000/);
    expect(set).toMatch(/Path=\//);
    expect(lines.some((line) => /^tc_browser=;/.test(line) && /Max-Age=0/.test(line) && !/Domain/i.test(line))).toBe(true);
  });
});

describe("where the cookie stays host-only", () => {
  const headersFor = (host: string) => new Headers({ host });

  it("on localhost, in development and in the demo", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2EE_ENABLED", "false");
    vi.stubEnv("CHAT_ORIGIN", "");
    vi.stubEnv("MAIN_ORIGIN", "");
    expect(browserCookieDomain(headersFor("localhost:3000"))).toBeUndefined();
    const response = (await proxy(new NextRequest("http://localhost:3000/servers"), event))!;
    expect(response.headers.get("set-cookie")).toMatch(/^tc_browser=[0-9a-f]{32};/);
    expect(response.headers.get("set-cookie")).not.toMatch(/domain/i);
    expect(response.headers.getSetCookie()).toHaveLength(1);
  });

  it("with a chat host on localhost or an address of numbers", () => {
    const env = (main: string, chat: string) => ({ E2EE_ENABLED: "true", MAIN_ORIGIN: main, CHAT_ORIGIN: chat });
    expect(browserCookieDomain(headersFor("chat.localhost:3000"), env("http://localhost:3000", "http://chat.localhost:3000"))).toBeUndefined();
    expect(browserCookieDomain(headersFor("127.0.0.1:3001"), env("http://127.0.0.1:3000", "http://127.0.0.1:3001"))).toBeUndefined();
  });

  it("with a chat host that is no subdomain of the main host", async () => {
    vi.stubEnv("CHAT_ORIGIN", "https://thecord-chat.example.org");
    const env = { E2EE_ENABLED: "true", MAIN_ORIGIN: `https://${MAIN}`, CHAT_ORIGIN: "https://thecord-chat.example.org" };
    expect(browserCookieDomain(headersFor(MAIN), env)).toBeUndefined();
    expect(browserCookieDomain(headersFor("thecord-chat.example.org"), env)).toBeUndefined();
    // A host that only ends in the main host's name is no subdomain of it
    expect(browserCookieDomain(headersFor(MAIN), { ...env, CHAT_ORIGIN: `https://evilthecord.konradsystems.se` })).toBeUndefined();
    const response = (await proxy(new NextRequest(`https://${MAIN}/`, { headers: { host: MAIN } }), event))!;
    expect(response.headers.get("set-cookie")).not.toMatch(/domain/i);
    expect(response.headers.getSetCookie()).toHaveLength(1);
  });

  it("with the split off, and on a request made to neither host", () => {
    expect(browserCookieDomain(headersFor(MAIN), { MAIN_ORIGIN: `https://${MAIN}`, CHAT_ORIGIN: `https://${CHAT}` })).toBeUndefined();
    const on = { E2EE_ENABLED: "true", MAIN_ORIGIN: `https://${MAIN}`, CHAT_ORIGIN: `https://${CHAT}` };
    expect(browserCookieDomain(headersFor("other.example.org"), on)).toBeUndefined();
    expect(browserCookieDomain(headersFor(CHAT), on)).toBe(MAIN);
    expect(browserCookieDomain(headersFor(MAIN), on)).toBe(MAIN);
  });
});
