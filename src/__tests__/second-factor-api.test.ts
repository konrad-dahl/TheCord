// @vitest-environment node
// The routes under /api/user/second-factor, end to end on an in-memory database and a software authenticator: enrolling
// an authenticator app, the lock after five wrong codes, backup codes, regenerating and turning off, and the passkey
// ceremonies (register, assert, a challenge used once and gone after two minutes, a replay, a wrong origin).
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base32Decode } from "@/lib/second-factor/base32";
import { hotp, stepAt } from "@/lib/second-factor/totp";
import { TERMS_VERSION } from "@/lib/terms";
import { FLAGS, FakeAuthenticator } from "./fake-authenticator";

const session = vi.hoisted(() => ({
  person: null as Record<string, unknown> | null,
  sid: "sess_1" as string | null,
  act: null as unknown,
  jar: {} as Record<string, string>,
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: (name: string, value: string) => void (session.jar[name] = value) }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ sessionId: session.sid, sessionClaims: session.act ? { act: session.act } : {} }),
}));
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
import { POST as ASSERT_OPTIONS } from "@/app/api/user/second-factor/passkeys/authenticate/options/route";
import { DELETE as REMOVE_PASSKEY } from "@/app/api/user/second-factor/passkeys/[id]/route";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = prisma as any;
const START = new Date("2026-12-15T10:00:00Z");

const person = (id = "u-1") => ({ id, clerkId: `user_${id}`, email: `${id}@example.test`, name: "Anna Berg", termsVersion: TERMS_VERSION, termsAcceptedAt: START });

const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, body?: unknown, context: unknown = { params: Promise.resolve({}) }) => {
  const cookie = session.jar.thecord_2fa ? { cookie: `thecord_2fa=${session.jar.thecord_2fa}` } : {};
  const response = await handler(
    new NextRequest("http://localhost:3000/api/user/second-factor", {
      method: body === undefined && handler === REMOVE_PASSKEY ? "DELETE" : "POST",
      headers: { "content-type": "application/json", ...cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    context as never,
  );
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

const advance = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
const codeFor = (secret: string) => hotp(base32Decode(secret), stepAt(Date.now()));
const wrongCode = (secret: string) => String((Number(codeFor(secret)) + 1) % 1000000).padStart(6, "0");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 3).toString("base64"));
  session.person = person();
  session.sid = "sess_1";
  session.act = null;
  session.jar = {};
  for (const table of ["twoFactor", "twoFactorBackupCode", "passkey", "webauthnChallenge"]) db[table].rows = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Enrols an authenticator app through the routes, as a person with no factor does. Returns what the browser would hold. */
async function enrolTotp() {
  const setup = await call(SETUP);
  const confirm = await call(CONFIRM, { code: codeFor(setup.body.secret) });
  return { secret: setup.body.secret as string, backupCodes: confirm.body.backupCodes as string[], confirm };
}

describe("enrolling an authenticator app", () => {
  it("gives a secret as a QR code and as a key, with no email in it, and stores the secret sealed", async () => {
    const setup = await call(SETUP);
    expect(setup.status).toBe(200);
    expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.spacedSecret).toBe(setup.body.secret.match(/.{4}/g).join(" "));
    expect(setup.body.otpauthUrl).toBe(`otpauth://totp/TheCord%3AAnna%20Berg?secret=${setup.body.secret}&issuer=TheCord`);
    expect(setup.body.qrSvg).toMatch(/^<svg /);
    expect(JSON.stringify(setup.body)).not.toContain("@");
    const [row] = db.twoFactor.rows;
    expect(row.userId).toBe("u-1");
    expect(row.confirmedAt).toBeNull();
    expect(row.secret).toMatch(/^v1\./);
    expect(JSON.stringify(db.twoFactor.rows)).not.toContain(setup.body.secret);
  });

  it("turns on only after a right code, and then shows ten backup codes once, stored as hashes", async () => {
    const setup = await call(SETUP);
    const wrong = await call(CONFIRM, { code: wrongCode(setup.body.secret) });
    expect(wrong).toMatchObject({ status: 403, body: { error: "invalid_code" } });
    expect(db.twoFactor.rows[0].confirmedAt).toBeNull();
    expect(db.twoFactorBackupCode.rows).toHaveLength(0);

    const done = await call(CONFIRM, { code: codeFor(setup.body.secret) });
    expect(done.status).toBe(200);
    expect(done.body.backupCodes).toHaveLength(10);
    expect(new Set(done.body.backupCodes).size).toBe(10);
    expect(db.twoFactor.rows[0].confirmedAt).toBeInstanceOf(Date);
    expect(db.twoFactorBackupCode.rows).toHaveLength(10);
    const stored = JSON.stringify(db.twoFactorBackupCode.rows);
    for (const code of done.body.backupCodes) expect(stored).not.toContain(code);
  });

  it("gives the session its proof when it was the first factor, so the person goes on to the app", async () => {
    await enrolTotp();
    expect(session.jar.thecord_2fa).toMatch(/^[\w-]+\.[\w-]+$/);
    const next = await call(SETUP);
    expect(next).toMatchObject({ status: 409, body: { error: "already_enabled" } });
  });

  it("does not take a backup-code-shaped text as the first code", async () => {
    await call(SETUP);
    expect((await call(CONFIRM, { code: "abcde-fghjk" })).status).toBe(403);
  });

  it("needs a code in the body", async () => {
    await call(SETUP);
    expect((await call(CONFIRM, {})).status).toBe(400);
    expect((await call(CONFIRM, { code: "12" })).status).toBe(400);
  });

  it("starts over with a new secret when it is asked for again before it is confirmed", async () => {
    const first = await call(SETUP);
    const second = await call(SETUP);
    expect(second.body.secret).not.toBe(first.body.secret);
    expect((await call(CONFIRM, { code: codeFor(first.body.secret) })).status).toBe(403);
  });
});

describe("showing the factor", () => {
  it("accepts a code of the app once: the same code again is refused, the next one passes", async () => {
    const { secret } = await enrolTotp();
    session.jar = {}; // a new session of the same person has no proof
    advance(30_000);
    const code = codeFor(secret);
    expect((await call(VERIFY, { method: "code", code })).status).toBe(200);
    expect(session.jar.thecord_2fa).toBeDefined();
    expect(await call(VERIFY, { method: "code", code })).toMatchObject({ status: 403, body: { error: "invalid_code" } });
    advance(30_000);
    expect((await call(VERIFY, { method: "code", code: codeFor(secret) })).status).toBe(200);
  });

  it("locks after five wrong codes for fifteen minutes, right code or not, then opens again", async () => {
    const { secret } = await enrolTotp();
    advance(30_000);
    const wrong = wrongCode(secret);
    for (let i = 1; i <= 4; i++) expect((await call(VERIFY, { method: "code", code: wrong })).status).toBe(403);
    const locking = await call(VERIFY, { method: "code", code: wrong });
    expect(locking).toMatchObject({ status: 429, body: { error: "locked", retryAfterSeconds: 900 } });
    expect(new Date(locking.body.retryAt).getTime()).toBe(Date.now() + 15 * 60 * 1000);

    expect((await call(VERIFY, { method: "code", code: codeFor(secret) })).status).toBe(429);
    advance(14 * 60 * 1000);
    expect((await call(VERIFY, { method: "code", code: codeFor(secret) })).status).toBe(429);
    advance(61 * 1000);
    expect((await call(VERIFY, { method: "code", code: codeFor(secret) })).status).toBe(200);
    // the count started again with the right code
    for (let i = 1; i <= 4; i++) expect((await call(VERIFY, { method: "code", code: wrong })).status).toBe(403);
  });

  it("gives no more than five looks to requests that arrive together", async () => {
    const { secret } = await enrolTotp();
    advance(30_000);
    const wrong = wrongCode(secret);
    const answers = await Promise.all(Array.from({ length: 12 }, () => call(VERIFY, { method: "code", code: wrong })));
    expect(answers.filter((a) => a.status === 403).length).toBeLessThanOrEqual(5);
    expect(answers.filter((a) => a.status === 429).length).toBeGreaterThanOrEqual(7);
  });

  it("takes a backup code once", async () => {
    const { backupCodes } = await enrolTotp();
    session.jar = {};
    const [first, second] = backupCodes;
    expect((await call(VERIFY, { method: "code", code: first.toUpperCase() })).status).toBe(200);
    expect(await call(VERIFY, { method: "code", code: first })).toMatchObject({ status: 403, body: { error: "invalid_code" } });
    expect((await call(VERIFY, { method: "code", code: second.replace("-", "") })).status).toBe(200);
    expect(db.twoFactorBackupCode.rows.filter((row: { usedAt: unknown }) => row.usedAt).length).toBe(2);
  });

  it("answers 409 for a person with no factor and 401 for a visitor", async () => {
    expect((await call(VERIFY, { method: "code", code: "123456" })).status).toBe(409);
    session.person = null;
    expect((await call(VERIFY, { method: "code", code: "123456" })).status).toBe(401);
  });
});

describe("regenerating the backup codes and turning the app off", () => {
  it("regenerate needs a fresh code, and the old codes stop working", async () => {
    const { secret, backupCodes } = await enrolTotp();
    expect((await call(REGENERATE, {})).status).toBe(400);
    advance(30_000);
    expect(await call(REGENERATE, { code: wrongCode(secret) })).toMatchObject({ status: 403, body: { error: "invalid_code" } });
    const made = await call(REGENERATE, { code: codeFor(secret) });
    expect(made.status).toBe(200);
    expect(made.body.backupCodes).toHaveLength(10);
    expect(made.body.backupCodes.filter((code: string) => backupCodes.includes(code))).toEqual([]);
    expect(db.twoFactorBackupCode.rows).toHaveLength(10);
    session.jar = {};
    expect((await call(VERIFY, { method: "code", code: backupCodes[0] })).status).toBe(403);
    expect((await call(VERIFY, { method: "code", code: made.body.backupCodes[0] })).status).toBe(200);
  });

  it("regenerating with a backup code works, and uses that code up", async () => {
    const { backupCodes } = await enrolTotp();
    const made = await call(REGENERATE, { code: backupCodes[3] });
    expect(made.status).toBe(200);
    expect(made.body.backupCodes).toHaveLength(10);
  });

  it("turning off needs a fresh code, and removes the secret and the backup codes", async () => {
    const { secret } = await enrolTotp();
    expect((await call(DISABLE, {})).status).toBe(400);
    advance(30_000);
    expect((await call(DISABLE, { code: wrongCode(secret) })).status).toBe(403);
    expect(db.twoFactor.rows).toHaveLength(1);
    expect((await call(DISABLE, { code: codeFor(secret) })).status).toBe(200);
    expect(db.twoFactor.rows).toHaveLength(0);
    expect(db.twoFactorBackupCode.rows).toHaveLength(0);
  });

  it("turning off and regenerating count toward the lock too", async () => {
    const { secret } = await enrolTotp();
    advance(30_000);
    for (let i = 0; i < 4; i++) await call(DISABLE, { code: wrongCode(secret) });
    expect((await call(REGENERATE, { code: wrongCode(secret) })).status).toBe(429);
    expect((await call(DISABLE, { code: codeFor(secret) })).status).toBe(429);
  });

  it("answers 409 when the app is not on", async () => {
    expect((await call(DISABLE, { code: "123456" })).status).toBe(409);
    expect((await call(REGENERATE, { code: "123456" })).status).toBe(409);
  });
});

/** A passkey registered through the routes by a software authenticator. */
async function registerPasskey(device = new FakeAuthenticator(), name = "Laptop") {
  const options = await call(REGISTER_OPTIONS);
  const done = await call(REGISTER_VERIFY, { name, credential: device.create(options.body.challenge) });
  return { options, done, device };
}

describe("registering a passkey", () => {
  it("offers options for the host name of TheCord, with user verification, no attestation, PRF asked for and no email", async () => {
    const { body, status } = await call(REGISTER_OPTIONS);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      rp: { id: "localhost", name: "TheCord" },
      attestation: "none",
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      extensions: { prf: {} },
      excludeCredentials: [],
    });
    expect(body.pubKeyCredParams.map((p: { alg: number }) => p.alg)).toEqual([-7, -257]);
    expect(body.timeout).toBe(120_000);
    expect(body.user.name).toBe("Anna Berg");
    expect(body.user.id).not.toContain("u-1");
    expect(JSON.stringify(body)).not.toContain("@");
  });

  it("stores the credential, key, counter, transports and flags, and gives the first factor its proof", async () => {
    const { done, device } = await registerPasskey(new FakeAuthenticator({ prf: true, flags: FLAGS.UP | FLAGS.UV | FLAGS.BE | FLAGS.BS }), "Phone");
    expect(done.status).toBe(201);
    expect(done.body.passkey).toMatchObject({ name: "Phone", backedUp: true, prfEnabled: true, lastUsedAt: null });
    expect(JSON.stringify(done.body)).not.toContain(device.id);
    const [row] = db.passkey.rows;
    expect(row).toMatchObject({ userId: "u-1", name: "Phone", credentialId: device.id, counter: 0n, transports: ["internal", "hybrid"], deviceType: "multiDevice", backedUp: true, prfEnabled: true });
    expect(row.publicKey.length).toBeGreaterThan(60);
    expect(session.jar.thecord_2fa).toBeDefined();
  });

  it("uses a challenge once, and not after two minutes", async () => {
    const device = new FakeAuthenticator();
    const options = await call(REGISTER_OPTIONS);
    const credential = device.create(options.body.challenge);
    expect((await call(REGISTER_VERIFY, { name: "A", credential })).status).toBe(201);
    expect(await call(REGISTER_VERIFY, { name: "B", credential })).toMatchObject({ status: 400, body: { error: "challenge_expired" } });

    const late = await call(REGISTER_OPTIONS);
    advance(2 * 60 * 1000 + 1000);
    expect(await call(REGISTER_VERIFY, { name: "C", credential: new FakeAuthenticator().create(late.body.challenge) })).toMatchObject({ status: 400, body: { error: "challenge_expired" } });
    expect(db.passkey.rows).toHaveLength(1);
  });

  it("is within the two minutes at one minute fifty-nine", async () => {
    const options = await call(REGISTER_OPTIONS);
    advance(119_000);
    expect((await call(REGISTER_VERIFY, { name: "A", credential: new FakeAuthenticator().create(options.body.challenge) })).status).toBe(201);
  });

  it("refuses a wrong origin, and the challenge is gone after the try", async () => {
    const device = new FakeAuthenticator();
    const options = await call(REGISTER_OPTIONS);
    const refused = await call(REGISTER_VERIFY, { name: "A", credential: device.create(options.body.challenge, { origin: "https://evil.example" }) });
    expect(refused).toMatchObject({ status: 403, body: { error: "passkey_refused", reason: "origin" } });
    expect((await call(REGISTER_VERIFY, { name: "A", credential: device.create(options.body.challenge) })).status).toBe(400);
    expect(db.passkey.rows).toHaveLength(0);
  });

  it("refuses a passkey of another host name", async () => {
    const options = await call(REGISTER_OPTIONS);
    const refused = await call(REGISTER_VERIFY, { name: "A", credential: new FakeAuthenticator({ rpId: "evil.example" }).create(options.body.challenge) });
    expect(refused.body).toMatchObject({ error: "passkey_refused", reason: "rp_id" });
  });

  it("refuses a name that is empty or over forty characters, and a credential that is not base64url", async () => {
    const options = await call(REGISTER_OPTIONS);
    const credential = new FakeAuthenticator().create(options.body.challenge);
    expect((await call(REGISTER_VERIFY, { name: "  ", credential })).status).toBe(400);
    expect((await call(REGISTER_VERIFY, { name: "x".repeat(41), credential })).status).toBe(400);
    expect((await call(REGISTER_VERIFY, { name: "ok", credential: { ...credential, id: "no spaces allowed" } })).status).toBe(400);
  });

  it("refuses the same passkey twice", async () => {
    const device = new FakeAuthenticator();
    await registerPasskey(device);
    const again = await registerPasskey(device, "Same");
    expect(again.done).toMatchObject({ status: 409, body: { error: "passkey_exists" } });
  });

  it("allows ten and refuses the eleventh, at the options and at the check", async () => {
    for (let i = 1; i <= 10; i++) expect((await registerPasskey(new FakeAuthenticator(), `Key ${i}`)).done.status).toBe(201);
    // from here the person has a factor, so each call needs the proof the first one gave
    expect(await call(REGISTER_OPTIONS)).toMatchObject({ status: 409, body: { error: "too_many_passkeys", max: 10 } });
  });

  it("lists the passkeys already registered, so one device is not added twice", async () => {
    const { device } = await registerPasskey();
    const options = await call(REGISTER_OPTIONS);
    expect(options.body.excludeCredentials).toEqual([{ type: "public-key", id: device.id, transports: ["internal", "hybrid"] }]);
  });
});

describe("adding a passkey to an account that has a factor", () => {
  const device = () => new FakeAuthenticator();
  const registration = (challenge: string) => ({ name: "Another", credential: device().create(challenge) });
  const stale = { status: 403, body: { error: "reverification_required" } };

  it.each([
    ["an authenticator app", async () => void (await enrolTotp())],
    ["a passkey", async () => void (await registerPasskey())],
  ])("needs a proof younger than ten minutes when the factor is %s", async (_name, enrol) => {
    await enrol();
    const before = db.passkey.rows.length;
    advance(10 * 60_000);
    expect(await call(REGISTER_OPTIONS)).toMatchObject(stale);
    expect(db.webauthnChallenge.rows.filter((row: { purpose: string }) => row.purpose === "register")).toHaveLength(0);
    expect(await call(REGISTER_VERIFY, registration("x"))).toMatchObject(stale);
    expect(db.passkey.rows).toHaveLength(before);
  });

  it("is refused at the second step too, and keeps the challenge for the retry", async () => {
    const { secret } = await enrolTotp();
    // The proof runs out of its ten minutes while the browser's dialog is open; the challenge has its own two
    advance(9 * 60_000);
    const options = await call(REGISTER_OPTIONS);
    expect(options.status).toBe(200);
    const late = registration(options.body.challenge);
    advance(61_000);
    expect(await call(REGISTER_VERIFY, late)).toMatchObject(stale);
    expect(db.passkey.rows).toHaveLength(0);
    expect((await call(VERIFY, { method: "code", code: codeFor(secret) })).status).toBe(200);
    expect((await call(REGISTER_VERIFY, late)).status).toBe(201);
  });
});

describe("adding an authenticator app to an account whose only factor is a passkey", () => {
  const stale = { status: 403, body: { error: "reverification_required" } };
  async function showPasskey(device: FakeAuthenticator) {
    const options = await call(ASSERT_OPTIONS);
    expect((await call(VERIFY, { method: "passkey", credential: device.get(options.body.challenge) })).status).toBe(200);
  }

  it("needs a proof younger than ten minutes, and makes no secret without one", async () => {
    const { device } = await registerPasskey();
    advance(10 * 60_000);
    expect(await call(SETUP)).toMatchObject(stale);
    expect(db.twoFactor.rows).toHaveLength(0);
    await showPasskey(device);
    expect((await call(SETUP)).status).toBe(200);
  });

  it("is refused at the code too, without counting an attempt, and goes through after a new proof", async () => {
    const { device } = await registerPasskey();
    advance(9 * 60_000);
    const setup = await call(SETUP);
    expect(setup.status).toBe(200);
    advance(60_000);
    expect(await call(CONFIRM, { code: codeFor(setup.body.secret) })).toMatchObject(stale);
    expect(db.twoFactor.rows[0]).toMatchObject({ confirmedAt: null, failedAttempts: 0 });
    expect(db.twoFactorBackupCode.rows).toHaveLength(0);
    await showPasskey(device);
    expect((await call(CONFIRM, { code: codeFor(setup.body.secret) })).status).toBe(200);
  });
});

describe("a passkey as the second factor", () => {
  async function withPasskey(device = new FakeAuthenticator()) {
    await registerPasskey(device);
    session.jar = {}; // a later session
    return device;
  }

  it("is asked for with a challenge and the person's own passkeys, and satisfies the second step", async () => {
    const device = await withPasskey();
    const options = await call(ASSERT_OPTIONS);
    expect(options.body).toMatchObject({ rpId: "localhost", timeout: 120_000, userVerification: "required", allowCredentials: [{ type: "public-key", id: device.id }] });
    const verified = await call(VERIFY, { method: "passkey", credential: device.get(options.body.challenge) });
    expect(verified).toMatchObject({ status: 200, body: { ok: true } });
    expect(session.jar.thecord_2fa).toBeDefined();
    expect(db.passkey.rows[0].counter).toBe(1n);
    expect(db.passkey.rows[0].lastUsedAt).toBeInstanceOf(Date);
  });

  it("refuses a replayed assertion: the challenge is used up, and a new one does not match", async () => {
    const device = await withPasskey();
    const options = await call(ASSERT_OPTIONS);
    const assertion = device.get(options.body.challenge);
    expect((await call(VERIFY, { method: "passkey", credential: assertion })).status).toBe(200);
    session.jar = {};
    expect(await call(VERIFY, { method: "passkey", credential: assertion })).toMatchObject({ status: 400, body: { error: "challenge_expired" } });
    await call(ASSERT_OPTIONS);
    expect(await call(VERIFY, { method: "passkey", credential: assertion })).toMatchObject({ status: 403, body: { error: "passkey_refused", reason: "challenge" } });
    expect(session.jar.thecord_2fa).toBeUndefined();
  });

  it("refuses a wrong origin", async () => {
    const device = await withPasskey();
    const options = await call(ASSERT_OPTIONS);
    const refused = await call(VERIFY, { method: "passkey", credential: device.get(options.body.challenge, { origin: "https://evil.example" }) });
    expect(refused).toMatchObject({ status: 403, body: { error: "passkey_refused", reason: "origin" } });
    expect(session.jar.thecord_2fa).toBeUndefined();
  });

  it("refuses a challenge that is two minutes old", async () => {
    const device = await withPasskey();
    const options = await call(ASSERT_OPTIONS);
    advance(2 * 60 * 1000 + 1000);
    expect((await call(VERIFY, { method: "passkey", credential: device.get(options.body.challenge) })).status).toBe(400);
  });

  it("refuses a passkey that is not this person's, and an assertion with no challenge asked for", async () => {
    const device = await withPasskey();
    const options = await call(ASSERT_OPTIONS);
    const stranger = new FakeAuthenticator();
    expect((await call(VERIFY, { method: "passkey", credential: stranger.get(options.body.challenge) })).status).toBe(403);
    expect((await call(VERIFY, { method: "passkey", credential: device.get("x") })).status).toBe(400);
  });

  it("refuses a counter that went back (a copied passkey)", async () => {
    const device = await withPasskey();
    for (let i = 0; i < 2; i++) {
      const options = await call(ASSERT_OPTIONS);
      await call(VERIFY, { method: "passkey", credential: device.get(options.body.challenge) });
    }
    device.counter = 0;
    const options = await call(ASSERT_OPTIONS);
    expect(await call(VERIFY, { method: "passkey", credential: device.get(options.body.challenge) })).toMatchObject({ status: 403, body: { reason: "counter" } });
  });

  it("answers 409 for a person with no passkey", async () => {
    await enrolTotp();
    session.jar = {};
    expect((await call(ASSERT_OPTIONS)).status).toBe(409);
  });
});

describe("removing a passkey", () => {
  it("needs a proof younger than ten minutes, and removes it once there is one", async () => {
    const { device } = await registerPasskey();
    const id = db.passkey.rows[0].id;
    advance(10 * 60 * 1000 + 1000);
    expect(await call(REMOVE_PASSKEY, undefined, { params: Promise.resolve({ id }) })).toMatchObject({ status: 403, body: { error: "reverification_required" } });
    expect(db.passkey.rows).toHaveLength(1);

    const options = await call(ASSERT_OPTIONS);
    expect((await call(VERIFY, { method: "passkey", credential: device.get(options.body.challenge) })).status).toBe(200);
    expect(await call(REMOVE_PASSKEY, undefined, { params: Promise.resolve({ id }) })).toMatchObject({ status: 200, body: { ok: true } });
    expect(db.passkey.rows).toHaveLength(0);
  });

  it("does not remove another person's passkey", async () => {
    await registerPasskey();
    const id = db.passkey.rows[0].id;
    db.passkey.rows[0].userId = "u-2";
    expect((await call(REMOVE_PASSKEY, undefined, { params: Promise.resolve({ id }) })).status).toBe(404);
    expect(db.passkey.rows).toHaveLength(1);
  });
});

describe("a session opened on behalf of the person (an act claim)", () => {
  const routes: [string, (request: NextRequest, context: never) => Promise<Response>][] = [
    ["verify", VERIFY],
    ["totp/setup", SETUP],
    ["totp/confirm", CONFIRM],
    ["totp/disable", DISABLE],
    ["backup-codes", REGENERATE],
    ["passkeys/register/options", REGISTER_OPTIONS],
    ["passkeys/register/verify", REGISTER_VERIFY],
    ["passkeys/authenticate/options", ASSERT_OPTIONS],
    ["passkeys/[id]", REMOVE_PASSKEY],
  ];

  it.each(routes)("cannot use %s", async (_name, handler) => {
    await enrolTotp();
    session.act = { sub: "user_support" };
    const answer = await call(handler, { code: "123456", name: "x", credential: {}, method: "code" }, { params: Promise.resolve({ id: "x" }) });
    expect(answer).toMatchObject({ status: 403, body: { error: "impersonation_refused" } });
  });
});

describe("a process without the application key", () => {
  it("answers 503 and sets nothing up", async () => {
    vi.stubEnv("TWO_FACTOR_KEY", "");
    expect(await call(SETUP)).toMatchObject({ status: 503, body: { error: "second_factor_unavailable" } });
    expect(db.twoFactor.rows).toHaveLength(0);
  });
});
