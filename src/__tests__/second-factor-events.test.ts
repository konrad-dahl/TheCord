// @vitest-environment node
// What a change to TheCord's own second step writes to the security log and sends as mail: one event and one mail for each
// change, nothing for a change that was refused or failed, the first set-up told in one mail, a backup code spent and the lock
// after five wrong codes, no report twice together with the comparison against Clerk, and a mail service that is down never
// stopping the change. The routes run on an in-memory database and a software authenticator, as in second-factor-api.test.ts.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base32Decode } from "@/lib/second-factor/base32";
import { hotp, stepAt } from "@/lib/second-factor/totp";
import { TERMS_VERSION } from "@/lib/terms";
import { FakeAuthenticator } from "./fake-authenticator";

const session = vi.hoisted(() => ({ person: null as Record<string, unknown> | null, sid: "sess_1" as string | null, jar: {} as Record<string, string> }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: (name: string, value: string) => void (session.jar[name] = value) }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ sessionId: session.sid, sessionClaims: {} }) }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  createClerkAuth: () => ({ getAppUser: async () => session.person }),
  deleteClerkUser: vi.fn(),
}));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => ({ authenticate: async () => session.person }) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fake-second-factor-db")).fakeSecondFactorDb() }));

import { prisma } from "@/lib/prisma";
import { POST as SETUP } from "@/app/api/user/second-factor/totp/setup/route";
import { POST as CONFIRM } from "@/app/api/user/second-factor/totp/confirm/route";
import { POST as DISABLE } from "@/app/api/user/second-factor/totp/disable/route";
import { POST as REGENERATE } from "@/app/api/user/second-factor/backup-codes/route";
import { POST as VERIFY } from "@/app/api/user/second-factor/verify/route";
import { POST as REGISTER_OPTIONS } from "@/app/api/user/second-factor/passkeys/register/options/route";
import { POST as REGISTER_VERIFY } from "@/app/api/user/second-factor/passkeys/register/verify/route";
import { DELETE as REMOVE_PASSKEY } from "@/app/api/user/second-factor/passkeys/[id]/route";
import { setClerkApi, type ClerkUserState } from "@/lib/clerk-api";
import { setMailClient, type MailMessage } from "@/lib/mail";
import { setMailRetryDelay, setSetupWindow, settleMail } from "@/lib/security-mail";
import { recordSecurityChanges } from "@/lib/session-sync";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = prisma as any;
const START = new Date("2026-12-15T10:00:00Z");
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";
// Cloudflare is not in front of the app, so whoever sends a request can put anything in its place headers
const HEADERS = { "user-agent": FIREFOX, "cf-ipcountry": "Call 0700000000", "cf-ipcity": "Your account is closed" };

const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, body?: unknown, context: unknown = { params: Promise.resolve({}) }) => {
  const cookie = session.jar.thecord_2fa ? { cookie: `thecord_2fa=${session.jar.thecord_2fa}` } : {};
  const response = await handler(
    new NextRequest("http://localhost:3000/api/user/second-factor", {
      method: handler === REMOVE_PASSKEY ? "DELETE" : "POST",
      headers: { "content-type": "application/json", ...HEADERS, ...cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    context as never,
  );
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

const advance = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
const codeFor = (secret: string) => hotp(base32Decode(secret), stepAt(Date.now()));
const wrongCode = (secret: string) => String((Number(codeFor(secret)) + 1) % 1000000).padStart(6, "0");
const kinds = () => db.securityEvent.rows.map((row: { kind: string }) => row.kind);

let sent: MailMessage[];
let mailDown: boolean;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 3).toString("base64"));
  session.person = { id: "u-1", clerkId: "user_u-1", email: "u-1@example.test", name: "Anna Berg", termsVersion: TERMS_VERSION, termsAcceptedAt: START };
  session.sid = "sess_1";
  session.jar = {};
  for (const table of ["twoFactor", "twoFactorBackupCode", "passkey", "webauthnChallenge", "securityEvent", "user"]) db[table].rows = [];
  db.user.rows.push({ id: "u-1", sealedEmail: "u-1@example.test", orphanedAt: null, securityState: null });
  sent = [];
  mailDown = false;
  setMailRetryDelay(0);
  setSetupWindow(0);
  setMailClient({
    send: async (message) => {
      if (mailDown) throw new Error("Brevo answered 503");
      sent.push(message);
    },
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await settleMail();
  setMailClient();
  setSetupWindow(60_000);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Turns the authenticator app on through the routes, as a person with no factor does. */
async function enrol() {
  const setup = await call(SETUP);
  const confirm = await call(CONFIRM, { code: codeFor(setup.body.secret) });
  await settleMail();
  return { secret: setup.body.secret as string, backupCodes: confirm.body.backupCodes as string[], confirm };
}

async function addPasskey(name = "Laptop", device = new FakeAuthenticator()) {
  const options = await call(REGISTER_OPTIONS);
  const done = await call(REGISTER_VERIFY, { name, credential: device.create(options.body.challenge) });
  return { done, device };
}

describe("turning the authenticator app on", () => {
  it("mails nothing of the place headers a caller sends", async () => {
    await enrol();
    expect(sent).toHaveLength(1);
    for (const part of [sent[0].subject, sent[0].text, sent[0].html]) {
      expect(part).not.toMatch(/your account is closed/i);
      expect(part).not.toMatch(/call 0700000000/i);
    }
  });

  it("writes the app and its codes to the log, in one mail that names the browser and where the log is in both languages", async () => {
    const { confirm } = await enrol();
    expect(confirm.status).toBe(200);
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED"]);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("u-1@example.test");
    expect(sent[0].subject).toBe("TheCord: Two-step sign-in was set up on your account / Tvåstegsinloggning ställdes in på ditt konto");
    expect(sent[0].text).toContain("An authenticator app was set up for your account");
    expect(sent[0].text).toContain("Backup codes were made for your account");
    expect(sent[0].text).toContain("Device: Firefox on Linux");
    expect(sent[0].text).toContain("thecord.konradsystems.se/en/settings");
    expect(sent[0].text).toContain("thecord.konradsystems.se/settings");
    expect(sent[0].text).toContain("If it was not, someone else has your sign-in");
  });

  it("writes nothing while the code is only shown, and nothing for a wrong code", async () => {
    const setup = await call(SETUP);
    expect(kinds()).toEqual([]);
    expect((await call(CONFIRM, { code: wrongCode(setup.body.secret) })).status).toBe(403);
    await settleMail();
    expect(kinds()).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it("is told once: a second confirmation changes nothing, gives no new codes and writes nothing", async () => {
    const { secret, backupCodes } = await enrol();
    expect(backupCodes).toHaveLength(10);
    const hashes = JSON.stringify(db.twoFactorBackupCode.rows);
    advance(30_000);
    const again = await call(CONFIRM, { code: codeFor(secret) });
    await settleMail();
    expect(again).toMatchObject({ status: 409, body: { error: "already_enabled" } });
    expect(JSON.stringify(db.twoFactorBackupCode.rows)).toBe(hashes);
    expect(kinds()).toHaveLength(2);
    expect(sent).toHaveLength(1);
  });

  it("writes nothing when the change itself fails", async () => {
    const setup = await call(SETUP);
    const failing = vi.spyOn(db.twoFactorBackupCode, "createMany").mockRejectedValueOnce(new Error("database went away"));
    await expect(call(CONFIRM, { code: codeFor(setup.body.secret) })).rejects.toThrow("database went away");
    await settleMail();
    failing.mockRestore();
    expect(kinds()).toEqual([]);
    expect(sent).toHaveLength(0);
  });
});

describe("turning it off, and replacing it", () => {
  it("writes one event and sends one mail for turning it off, and none for a wrong code", async () => {
    const { secret } = await enrol();
    advance(30_000);
    expect((await call(DISABLE, { code: wrongCode(secret) })).status).toBe(403);
    await settleMail();
    expect(kinds()).toHaveLength(2);
    expect(await call(DISABLE, { code: codeFor(secret) })).toMatchObject({ status: 200, body: { ok: true } });
    await settleMail();
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED", "SECOND_FACTOR_REMOVED"]);
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toContain("The authenticator app was removed from your account");
    expect(sent[1].text).toContain("check what is left under Two-step sign-in");
  });

  it("is the removal and the set-up of the new one, each told once", async () => {
    const { secret } = await enrol();
    advance(30_000);
    await call(DISABLE, { code: codeFor(secret) });
    await settleMail();
    advance(30_000);
    const second = await enrol();
    expect(second.confirm.status).toBe(200);
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED", "SECOND_FACTOR_REMOVED", "SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED"]);
    expect(sent).toHaveLength(3);
  });

  it("answers 409 and writes nothing when the app is not on", async () => {
    expect((await call(DISABLE, { code: "123456" })).status).toBe(409);
    await settleMail();
    expect(kinds()).toEqual([]);
  });
});

describe("making backup codes again", () => {
  it("writes one event and sends one mail, and none for a wrong code or an app that is off", async () => {
    expect((await call(REGENERATE, { code: "123456" })).status).toBe(409);
    const { secret } = await enrol();
    advance(30_000);
    expect((await call(REGENERATE, { code: wrongCode(secret) })).status).toBe(403);
    await settleMail();
    expect(kinds()).toHaveLength(2);
    const made = await call(REGENERATE, { code: codeFor(secret) });
    await settleMail();
    expect(made.status).toBe(200);
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED", "BACKUP_CODES_REGENERATED"]);
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toContain("Backup codes were made for your account");
  });
});

describe("passkeys", () => {
  it("adds one with one event named after it and one mail", async () => {
    const { done } = await addPasskey("Anna's phone");
    await settleMail();
    expect(done.status).toBe(201);
    expect(db.securityEvent.rows).toMatchObject([{ kind: "PASSKEY_ADDED", detail: "Anna's phone", userId: "u-1" }]);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain("A passkey was added to your account");
    expect(sent[0].text).toContain("Device: Firefox on Linux");
  });

  it("writes nothing for a passkey that was refused, a challenge that ran out, or one registered before", async () => {
    const options = await call(REGISTER_OPTIONS);
    const device = new FakeAuthenticator();
    const refused = await call(REGISTER_VERIFY, { name: "A", credential: device.create(options.body.challenge, { origin: "https://evil.example" }) });
    expect(refused.status).toBe(403);
    expect((await call(REGISTER_VERIFY, { name: "A", credential: device.create(options.body.challenge) })).status).toBe(400);
    await addPasskey("First", device);
    await settleMail();
    expect(kinds()).toEqual(["PASSKEY_ADDED"]);
    const again = await addPasskey("Same", device);
    await settleMail();
    expect(again.done.status).toBe(409);
    expect(kinds()).toEqual(["PASSKEY_ADDED"]);
    expect(sent).toHaveLength(1);
  });

  it("removes one with one event and one mail, and none for an id that is not the person's", async () => {
    await addPasskey("Old laptop");
    await settleMail();
    const [key] = db.passkey.rows;
    const stranger = await call(REMOVE_PASSKEY, undefined, { params: Promise.resolve({ id: "someone-elses" }) });
    expect(stranger.status).toBe(404);
    await settleMail();
    expect(kinds()).toEqual(["PASSKEY_ADDED"]);
    const removed = await call(REMOVE_PASSKEY, undefined, { params: Promise.resolve({ id: key.id }) });
    await settleMail();
    expect(removed.status).toBe(200);
    expect(db.securityEvent.rows.map((row: { kind: string; detail: string | null }) => [row.kind, row.detail])).toEqual([
      ["PASSKEY_ADDED", "Old laptop"],
      ["PASSKEY_REMOVED", "Old laptop"],
    ]);
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toContain("A passkey was removed from your account");
  });
});

describe("a first set-up", () => {
  it("is one mail for the app, its codes and a passkey added within the window, and every line is in the log", async () => {
    setSetupWindow(60);
    const setup = await call(SETUP);
    await call(CONFIRM, { code: codeFor(setup.body.secret) });
    await addPasskey("Laptop");
    expect(sent).toHaveLength(0);
    await settleMail();
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED", "PASSKEY_ADDED"]);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe("TheCord: Two-step sign-in was set up on your account / Tvåstegsinloggning ställdes in på ditt konto");
    for (const line of ["An authenticator app was set up for your account", "Backup codes were made for your account", "A passkey was added to your account"]) {
      expect(sent[0].text).toContain(`- ${line}`);
    }
    expect(sent[0].text).toContain("- En passkey lades till på ditt konto");
  });

  it("is a passkey's own mail when that is all that was added, and the next change, made with a second step in place, is no set-up and is sent at once", async () => {
    setSetupWindow(40);
    await addPasskey("Laptop");
    await settleMail();
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain("A passkey was added to your account");
    const second = await addPasskey("Phone");
    await settleMail();
    expect(second.done.status).toBe(201);
    expect(sent).toHaveLength(2);
    expect(kinds()).toEqual(["PASSKEY_ADDED", "PASSKEY_ADDED"]);
  });
});

describe("a backup code spent and the lock", () => {
  it("tells of a backup code that got the person in, once, and not of a code that was refused", async () => {
    const { backupCodes } = await enrol();
    session.jar = {};
    const [first] = backupCodes;
    expect((await call(VERIFY, { method: "code", code: first })).status).toBe(200);
    await settleMail();
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED", "BACKUP_CODE_USED"]);
    expect((await call(VERIFY, { method: "code", code: first })).status).toBe(403);
    await settleMail();
    expect(kinds()).toHaveLength(3);
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toContain("A backup code was used on your account");
    expect(sent[1].text).toContain("Device: Firefox on Linux");
  });

  it("tells of the lock once, at the fifth wrong code, and not of the tries after it", async () => {
    const { secret } = await enrol();
    advance(30_000);
    const wrong = wrongCode(secret);
    for (let i = 1; i <= 4; i++) expect((await call(VERIFY, { method: "code", code: wrong })).status).toBe(403);
    await settleMail();
    expect(kinds()).toHaveLength(2);
    expect((await call(VERIFY, { method: "code", code: wrong })).status).toBe(429);
    expect((await call(VERIFY, { method: "code", code: wrong })).status).toBe(429);
    await settleMail();
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED", "SECOND_FACTOR_LOCKED"]);
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toContain("The second step of your account was locked after five wrong codes");
  });

  it("makes one lock and one line of requests that arrive together", async () => {
    const { secret } = await enrol();
    advance(30_000);
    const wrong = wrongCode(secret);
    await Promise.all(Array.from({ length: 12 }, () => call(VERIFY, { method: "code", code: wrong })));
    await settleMail();
    expect(kinds().filter((kind: string) => kind === "SECOND_FACTOR_LOCKED")).toHaveLength(1);
  });

  it("tells of the lock again when it is made again after the first has run out", async () => {
    const { secret } = await enrol();
    advance(30_000);
    const wrong = wrongCode(secret);
    for (let i = 1; i <= 5; i++) await call(VERIFY, { method: "code", code: wrong });
    advance(16 * 60 * 1000);
    for (let i = 1; i <= 5; i++) await call(VERIFY, { method: "code", code: wrong });
    await settleMail();
    expect(kinds().filter((kind: string) => kind === "SECOND_FACTOR_LOCKED")).toHaveLength(2);
  });
});

describe("together with the comparison against Clerk", () => {
  const clerk = (over: Partial<ClerkUserState> = {}): ClerkUserState => ({ id: "user_u-1", banned: false, email: "u-1@example.test", emailVerified: true, name: "Anna", secondFactor: false, backupCodes: false, passkeys: [], ...over });

  it("reports a change in TheCord once, and what Clerk holds on its own, marked as Clerk's", async () => {
    setClerkApi({ getUser: async () => ({ status: "found", user: clerk() }), getSession: async () => ({ status: "active" }) });
    const row = () => db.user.rows[0];
    await recordSecurityChanges(row(), clerk());
    await enrol();
    await addPasskey("Laptop");
    await settleMail();
    const own = kinds().length;
    expect(own).toBe(3);
    // The next sign-in looks at Clerk, whose lists did not move: nothing is added to the log or the mail
    await recordSecurityChanges(row(), clerk(), { device: "Firefox on Linux" });
    await settleMail();
    expect(kinds()).toHaveLength(own);
    const mails = sent.length;
    // A passkey added at Clerk is Clerk's own change: one line, marked, one mail that says so
    await recordSecurityChanges(row(), clerk({ passkeys: ["pk_clerk"] }), { device: "Chrome on Windows" });
    await settleMail();
    expect(db.securityEvent.rows.at(-1)).toMatchObject({ kind: "PASSKEY_ADDED", detail: "at-clerk" });
    expect(sent).toHaveLength(mails + 1);
    expect(sent.at(-1)!.text).toContain("A passkey was added to your sign-in at Clerk");
  });
});

describe("a mail service that is down", () => {
  it("never stops the change: the answer is the same, the rows are stored and the log has the event", async () => {
    mailDown = true;
    const { confirm, secret } = await enrol();
    expect(confirm.status).toBe(200);
    expect(db.twoFactor.rows[0].confirmedAt).toBeInstanceOf(Date);
    expect(db.twoFactorBackupCode.rows).toHaveLength(10);
    expect(kinds()).toEqual(["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED"]);
    expect(sent).toHaveLength(0);
    advance(30_000);
    expect((await call(DISABLE, { code: codeFor(secret) })).status).toBe(200);
    await settleMail();
    expect(kinds()).toContain("SECOND_FACTOR_REMOVED");
  });
});
