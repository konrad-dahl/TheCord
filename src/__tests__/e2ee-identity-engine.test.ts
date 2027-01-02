// @vitest-environment node
// The identity of a person across devices, on the engine of the browser half and the real /api/e2ee routes (only the session and the
// ten-minute rule are faked): the first device's set-up and its mandatory acknowledgement, a restore from the recovery key after every
// device is wiped, the same through a passkey's PRF output, a new device certified by an existing one through a short code, and a server
// that lies (a swapped key package, a device with no valid certificate, another identity under a contact, a changed request) caught
// by the client.
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, people, session } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser, approve, letIn } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { ApiError, type Fetch } from "@/lib/e2ee/api";
import { fromB64u, toB64u } from "@/lib/e2ee/bytes";
import { foldKeyLog, identityFromSeed, issueCertificate, LOG_KIND, LOG_START, newIdentity, sha256, signLogEntry, verifyCertificate } from "@/lib/e2ee/identity";
import { parseRecoveryKey } from "@/lib/e2ee/recovery";
import { ENROLMENT_TTL_MS, RECOVERY_MAX_WRONG } from "@/lib/e2ee-server/limits";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));
const stepUp = vi.hoisted(() => ({ fresh: true }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({
  requireFreshProof: vi.fn(async () => (stepUp.fresh ? null : NextResponse.json({ error: "reverification_required" }, { status: 403 }))),
}));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const A = people.alice.id;
const B = people.bob.id;
let aliceBrowser: Browser;
let bobBrowser: Browser;
let log: string[];

/** A fetch of `who` that notes every request, so a test can say what was and was not sent. */
const noted = (who: "alice" | "bob" | "carol", intercept?: Parameters<typeof routeFetch>[1]): Fetch => {
  const inner = routeFetch(who, intercept);
  return (input, init) => {
    log.push(`${init?.method ?? "GET"} ${new URL(input, "http://x").pathname.replace("/api/e2ee", "")}`);
    return inner(input, init);
  };
};
const tab = (browser: Browser, who: "alice" | "bob" | "carol", intercept?: Parameters<typeof routeFetch>[1]) => openTab(browser, noted(who, intercept), { profile: who });

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  stepUp.fresh = true;
  log = [];
  db.current.tables.member.rows.push(
    { id: "m1", userId: A, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: B, serverId: "s1", role: "MODERATOR" }, // a moderator: the commits that add someone else are the admins'
    { id: "m3", userId: people.carol.id, serverId: "s1", role: "GUEST" },
  );
  aliceBrowser = newBrowser();
  bobBrowser = newBrowser();
});
afterEach(() => vi.unstubAllEnvs());

/** The state of a person's key log as a reader finds it. */
async function logOf(userId: string) {
  const rows = db.current.tables.e2eeKeyLogEntry.rows
    .filter((r) => r.userId === userId)
    .sort((a, b) => Number(a.seq - b.seq))
    .map((r) => ({ seq: Number(r.seq), prevHash: toB64u(r.prevHash), entry: toB64u(r.entry), hash: toB64u(r.hash) }));
  return foldKeyLog(userId, rows);
}

describe("the first device", () => {
  it("is set up in two steps, and the second needs the acknowledgement that losing every device and the key loses the history", async () => {
    const a = await tab(aliceBrowser, "alice");
    expect((await a.open()).state).toBe("setup");
    const { recoveryKey } = await a.beginSetup();
    expect(recoveryKey).toMatch(/^([0-9A-Z]{5}-){10}[0-9A-Z]{5}$/);
    // beginSetup again says the same key: a page that reloads shows what it showed
    expect((await a.beginSetup()).recoveryKey).toBe(recoveryKey);

    const before = log.length;
    for (const refused of [{ acknowledged: false }, {}, undefined, { acknowledged: "yes" }]) {
      await expect(a.completeSetup(refused as never)).rejects.toMatchObject({ name: "RecoveryAcknowledgementRequired" });
    }
    // not a request was made, and the server holds nothing of the person: no blob, no log, no device
    expect(log.length).toBe(before);
    const t = db.current.tables;
    expect([t.e2eeRecovery.rows.length, t.e2eeKeyLogEntry.rows.length, t.e2eeDevice.rows.length]).toEqual([0, 0, 0]);

    await a.completeSetup({ acknowledged: true });
    expect([t.e2eeRecovery.rows.length, t.e2eeKeyLogEntry.rows.length, t.e2eeDevice.rows.length]).toEqual([1, 1, 1]);
    expect(t.e2eeRecovery.rows[0].acknowledgedAt).toBeInstanceOf(Date);
    expect((await a.open()).state).toBe("ready");
  });

  it("makes an identity whose log, certificate and recovery blob agree, and the server holds none of its secrets", async () => {
    const a = await tab(aliceBrowser, "alice");
    const { deviceId, recoveryKey } = await provision(a);
    const keys = await logOf(A);
    expect(keys).toMatchObject({ version: 1, generation: 0, devices: [{ deviceId }] });
    const row = db.current.tables.e2eeDevice.rows[0];
    const cert = await verifyCertificate(row.certificate, { userId: A, identityKey: fromB64u(keys.identityKey), deviceId });
    expect(toB64u(cert.deviceKey)).toBe(keys.devices[0].deviceKey);
    // the blob opens with the recovery key, to the seed of the identity in the log; and with nothing the server has
    const { openSecretStorage } = await import("@/lib/e2ee/recovery");
    const seed = (await openSecretStorage(await parseRecoveryKey(recoveryKey!), A, db.current.tables.e2eeRecovery.rows[0].blob)).identitySeed;
    expect(toB64u((await identityFromSeed(seed)).publicKey)).toBe(keys.identityKey);
    const dump = db.current.dump().toLowerCase();
    expect(dump).not.toContain(Buffer.from(seed).toString("hex"));
    expect(dump).not.toContain(Buffer.from(seed).toString("base64url").toLowerCase());
    const secret = await parseRecoveryKey(recoveryKey!);
    expect(dump).not.toContain(Buffer.from(secret).toString("hex"));
    expect(dump).not.toContain(Buffer.from(secret).toString("base64url").toLowerCase());
  });

  it("asks for a fresh proof of the second factor when it registers the device", async () => {
    const a = await tab(aliceBrowser, "alice");
    await a.open();
    await a.beginSetup();
    stepUp.fresh = false;
    await expect(a.completeSetup({ acknowledged: true })).rejects.toMatchObject({ status: 403 });
    expect(db.current.tables.e2eeKeyLogEntry.rows).toHaveLength(0);
    stepUp.fresh = true;
    await a.completeSetup({ acknowledged: true });
    expect((await a.open()).state).toBe("ready");
  });

  it("carries on after a stop at any step", async () => {
    const a = await tab(aliceBrowser, "alice");
    await a.open();
    await a.beginSetup();
    // the key log answer is lost after the blob has been stored: the next try finds its place and goes on
    let failed = false;
    const flaky = await openTab(aliceBrowser, (input, init) => {
      if (!failed && init?.method === "POST" && input.endsWith("/devices")) {
        failed = true;
        throw new TypeError("network down");
      }
      return noted("alice")(input, init);
    }, { profile: "alice" });
    await expect(flaky.completeSetup({ acknowledged: true })).rejects.toThrow(/network/);
    expect(db.current.tables.e2eeKeyLogEntry.rows).toHaveLength(1);
    const again = await tab(aliceBrowser, "alice");
    expect((await again.open()).state).toBe("setup");
    await again.completeSetup({ acknowledged: true });
    expect(db.current.tables.e2eeKeyLogEntry.rows).toHaveLength(1);
    expect(db.current.tables.e2eeDevice.rows).toHaveLength(1);
    expect((await again.open()).state).toBe("ready");
  });
});

describe("losing every device", () => {
  /** Alice and Bob in a group with some history, and Bob's view of Alice pinned. */
  async function conversation() {
    const a = await tab(aliceBrowser, "alice");
    const b = await tab(bobBrowser, "bob");
    const first = await provision(a);
    await provision(b);
    const { groupId } = await a.createGroup("s1");
    await letIn(a, groupId, B);
    await b.joinWelcomesNow();
    await a.send(groupId, bytes("before the loss"));
    await b.receive(groupId);
    const seen = await b.contact(A);
    return { a, b, groupId, first, seen };
  }

  it("restores the identity from the recovery key on a new device: the same key, the same safety number, no warning", async () => {
    const { b, groupId, first, seen } = await conversation();
    const identityBefore = (await logOf(A)).identityKey;
    // Bob first saw Alice's identity when he checked her device in the group, and pinned it then
    expect(seen.status).toBe("unchanged");

    // every device is wiped: a new browser with nothing in it
    aliceBrowser = newBrowser();
    const fresh = await tab(aliceBrowser, "alice");
    const opened = await fresh.open();
    expect(opened.state).toBe("enrol");
    expect(opened.deviceId).not.toBe(first.deviceId);
    const restored = await fresh.restoreWithRecoveryKey(first.recoveryKey!, { revokeOthers: true });
    expect(restored.deviceId).toBe(opened.deviceId);

    // the identity is reproduced: the log still names it, no reset, one more version, the lost device gone and revoked
    const after = await logOf(A);
    expect(after.identityKey).toBe(identityBefore);
    expect(after).toMatchObject({ generation: 0, version: 2 });
    expect(after.devices.map((d) => d.deviceId)).toEqual([opened.deviceId]);
    expect(db.current.tables.e2eeDevice.rows.find((r) => r.id === first.deviceId).revokedAt).toBeInstanceOf(Date);
    expect((await fresh.open()).state).toBe("ready");

    // and Bob, who saw it before, sees the same identity, certifies the new device and talks to it
    const again = await b.contact(A);
    expect(again).toMatchObject({ status: "unchanged", safetyNumber: seen.safetyNumber });
    // (a server has one open group of its own, so the first one is closed before Bob makes the group the new device is added to)
    for (const row of db.current.tables.e2eeGroup.rows) row.closedAt = new Date();
    const g2 = await b.createGroup("s1");
    await approve(b, g2.groupId, A);
    expect((await b.addDevices(g2.groupId, A)).added).toEqual([opened.deviceId]);
    await fresh.joinWelcomesNow();
    await b.send(g2.groupId, bytes("welcome back"));
    expect((await fresh.receive(g2.groupId)).map((m) => str(m.plaintext))).toEqual(["welcome back"]);
    // what was said before is not there: the history lived on the devices that were lost
    expect((await fresh.groups()).map((g) => g.groupId)).toEqual([g2.groupId]);
    void groupId;
  });

  it("is not tricked into restoring another identity: a blob that opens to a key the log does not name is refused", async () => {
    const { first } = await conversation();
    // the server puts another person's blob (made under the same key) in place of the real one
    const stranger = await newIdentity();
    const { sealSecretStorage } = await import("@/lib/e2ee/recovery");
    const secret = await parseRecoveryKey(first.recoveryKey!);
    db.current.tables.e2eeRecovery.rows[0].blob = Buffer.from(await sealSecretStorage(secret, A, { identitySeed: stranger.seed }));
    aliceBrowser = newBrowser();
    const fresh = await tab(aliceBrowser, "alice");
    await fresh.open();
    await expect(fresh.restoreWithRecoveryKey(first.recoveryKey!)).rejects.toMatchObject({ name: "RestoreMismatchError" });
    expect((await fresh.open()).state).toBe("enrol");
    expect(db.current.tables.e2eeDevice.rows.filter((r) => r.userId === A && !r.revokedAt)).toHaveLength(1);
  });

  it("keeps the other devices unless asked to revoke them", async () => {
    const { first } = await conversation();
    aliceBrowser = newBrowser();
    const fresh = await tab(aliceBrowser, "alice");
    await fresh.open();
    await fresh.restoreWithRecoveryKey(first.recoveryKey!.toLowerCase());
    expect((await logOf(A)).devices).toHaveLength(2);
    expect(db.current.tables.e2eeDevice.rows.every((r) => !r.revokedAt)).toBe(true);
  });

  it("finds a typing mistake in the key before it sends anything", async () => {
    const { first } = await conversation();
    aliceBrowser = newBrowser();
    const fresh = await tab(aliceBrowser, "alice");
    await fresh.open();
    const typed = first.recoveryKey!.split("");
    typed[7] = typed[7] === "A" ? "B" : "A";
    const before = log.length;
    await expect(fresh.restoreWithRecoveryKey(typed.join(""))).rejects.toMatchObject({ name: "RecoveryError", message: expect.stringMatching(/typing mistake/) });
    expect(log.slice(before).some((l) => l.includes("/recovery/blob"))).toBe(false);
  });

  it("asks for a fresh proof of the second factor before the blob is released, and counts nothing against the key", async () => {
    const { first } = await conversation();
    aliceBrowser = newBrowser();
    const fresh = await tab(aliceBrowser, "alice");
    await fresh.open();
    stepUp.fresh = false;
    await expect(fresh.restoreWithRecoveryKey(first.recoveryKey!)).rejects.toMatchObject({ status: 403 });
    expect(db.current.tables.e2eeRecovery.rows[0].failedAttempts).toBe(0);
    stepUp.fresh = true;
    await fresh.restoreWithRecoveryKey(first.recoveryKey!);
  });

  it("locks the blob after ten wrong recovery keys, and then refuses the right one too", async () => {
    const { first } = await conversation();
    aliceBrowser = newBrowser();
    const fresh = await tab(aliceBrowser, "alice");
    await fresh.open();
    const wrongKey = async () => (await import("@/lib/e2ee/recovery")).formatRecoveryKey(randomBytes(32));
    for (let i = 1; i < RECOVERY_MAX_WRONG; i++) await expect(fresh.restoreWithRecoveryKey(await wrongKey()), `try ${i}`).rejects.toMatchObject({ status: 403 });
    await expect(fresh.restoreWithRecoveryKey(await wrongKey())).rejects.toMatchObject({ status: 429 });
    const locked = await fresh.restoreWithRecoveryKey(first.recoveryKey!).catch((e) => e);
    expect(locked).toBeInstanceOf(ApiError);
    expect(locked.status).toBe(429);
    expect(locked.body.error).toBe("locked");
    expect((await fresh.open()).state).toBe("enrol");
  });

  it("restores through a passkey's PRF output when the person set one up, and not with another passkey's output", async () => {
    const { a, first } = await conversation();
    const identityBefore = (await logOf(A)).identityKey;
    db.current.tables.passkey.rows.push({ id: "pk-1", userId: A, credentialId: "cred-1", prfEnabled: true });
    const prfOutput = randomBytes(32);
    await a.addPasskeyUnlock({ passkeyId: "pk-1", credentialId: "cred-1", prfOutput }, first.recoveryKey!);
    expect((await a.recoveryStatus()).passkeys).toEqual([{ passkeyId: "pk-1", credentialId: "cred-1" }]);

    aliceBrowser = newBrowser();
    const fresh = await tab(aliceBrowser, "alice");
    await fresh.open();
    await expect(fresh.restoreWithPasskey({ passkeyId: "pk-1", credentialId: "cred-1", prfOutput: randomBytes(32) })).rejects.toMatchObject({ status: 403 });
    await fresh.restoreWithPasskey({ passkeyId: "pk-1", credentialId: "cred-1", prfOutput }, { revokeOthers: true });
    expect((await fresh.open()).state).toBe("ready");
    expect(await logOf(A)).toMatchObject({ identityKey: identityBefore, generation: 0 });
  });

  it("refuses to give a passkey the recovery key unless the key is the right one", async () => {
    const { a } = await conversation();
    db.current.tables.passkey.rows.push({ id: "pk-1", userId: A, prfEnabled: true });
    const wrong = await (await import("@/lib/e2ee/recovery")).formatRecoveryKey(randomBytes(32));
    await expect(a.addPasskeyUnlock({ passkeyId: "pk-1", credentialId: "c", prfOutput: randomBytes(32) }, wrong)).rejects.toMatchObject({ status: 403 });
    expect(db.current.tables.e2eeRecoveryPasskey.rows).toHaveLength(0);
  });

  it("starts over for a person who lost the devices and the key: a reset, the old devices revoked, contacts warned", async () => {
    const { b, seen } = await conversation();
    aliceBrowser = newBrowser();
    const fresh = await tab(aliceBrowser, "alice");
    expect((await fresh.open()).state).toBe("enrol");
    await fresh.beginSetup();
    await fresh.completeSetup({ acknowledged: true });
    const keys = await logOf(A);
    expect(keys.generation).toBe(1);
    expect(db.current.tables.e2eeDevice.rows.filter((r) => r.userId === A && !r.revokedAt)).toHaveLength(1);
    // Bob sees a different key than the one he pinned
    const warned = await b.contact(A);
    expect(warned.status).toBe("changed");
    expect(warned.safetyNumber).not.toBe(seen.safetyNumber);
    expect(warned.previousSafetyNumber).toBe(seen.safetyNumber);
  });
});

describe("a new device certified by a device the person has", () => {
  async function twoDevices() {
    const a1 = await tab(aliceBrowser, "alice");
    const first = await provision(a1);
    const second = newBrowser();
    const a2 = await tab(second, "alice");
    expect((await a2.open()).state).toBe("enrol");
    return { a1, a2, first, second };
  }

  it("is asked for with a short code, typed on the device that has the identity, and the new device takes the answer", async () => {
    const { a1, a2, first } = await twoDevices();
    const asked = await a2.requestEnrolment();
    // 80 bits: a server has no way to find the code from the request
    expect(asked.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    expect((await a2.open()).state).toBe("pending");
    expect(await a2.completeEnrolment()).toMatchObject({ done: false });

    const waiting = await a1.waitingEnrolments();
    expect(waiting).toHaveLength(1);
    // the server lists the request, and nobody but the new device's screen has the code
    expect(JSON.stringify(waiting)).not.toContain(asked.code);
    await expect(a1.approveEnrolment("AAAA-AAAA-AAAA-AAAA")).rejects.toMatchObject({ name: "EnrolmentError" });
    expect(db.current.tables.e2eeEnrolment.rows[0].answer).toBeNull();
    // typed any way a person types it
    await a1.approveEnrolment(asked.code.toLowerCase().replaceAll("-", " "));
    expect(await a2.completeEnrolment()).toMatchObject({ done: true });
    expect((await a2.open()).state).toBe("ready");

    const keys = await logOf(A);
    expect(keys.devices.map((d) => d.deviceId).sort()).toEqual([first.deviceId, (await a2.open()).deviceId].sort());
    expect(keys).toMatchObject({ version: 2, generation: 0 });
    // the server kept the answer, which is sealed: the seed is not in it, nor anywhere else the server holds
    const { openSecretStorage } = await import("@/lib/e2ee/recovery");
    const seed = (await openSecretStorage(await parseRecoveryKey(first.recoveryKey!), A, db.current.tables.e2eeRecovery.rows[0].blob)).identitySeed;
    expect(db.current.dump().toLowerCase()).not.toContain(Buffer.from(seed).toString("hex"));
    // the device that took the answer cleared the request, so nothing of the exchange is left on the server
    expect(db.current.tables.e2eeEnrolment.rows).toHaveLength(0);
  });

  it("is not approved after ten minutes by the approving device's own clock, however long the server keeps the request", async () => {
    const { a1, a2 } = await twoDevices();
    const asked = await a2.requestEnrolment();
    // the server ignores its own expiry and goes on listing the request
    db.current.tables.e2eeEnrolment.rows[0].expiresAt = new Date(Date.now() + 24 * 60 * 60_000);
    const late = await openTab(aliceBrowser, noted("alice"), { profile: "alice", now: () => Date.now() + ENROLMENT_TTL_MS + 3 * 60_000 });
    await expect(late.approveEnrolment(asked.code)).rejects.toMatchObject({ name: "EnrolmentExpiredError" });
    // and a request dated ahead of the approving device's clock would outlive the limit, so it is refused too
    const early = await openTab(aliceBrowser, noted("alice"), { profile: "alice", now: () => Date.now() - 3 * 60_000 });
    await expect(early.approveEnrolment(asked.code)).rejects.toMatchObject({ name: "EnrolmentExpiredError" });
    expect(db.current.tables.e2eeEnrolment.rows[0].answer).toBeNull();
    expect((await logOf(A)).devices).toHaveLength(1);
    // inside the limit, with clocks a minute apart, it goes through
    const near = await openTab(aliceBrowser, noted("alice"), { profile: "alice", now: () => Date.now() - 60_000 });
    await near.approveEnrolment(asked.code);
    void a1;
  });

  it("asks for a fresh proof of the second factor, both to ask and to approve", async () => {
    const { a1, a2 } = await twoDevices();
    stepUp.fresh = false;
    await expect(a2.requestEnrolment()).rejects.toMatchObject({ status: 403 });
    stepUp.fresh = true;
    const asked = await a2.requestEnrolment();
    stepUp.fresh = false;
    await expect(a1.approveEnrolment(asked.code)).rejects.toMatchObject({ status: 403 });
    expect(db.current.tables.e2eeEnrolment.rows[0].answer).toBeNull();
    stepUp.fresh = true;
    await a1.approveEnrolment(asked.code);
  });

  it("is certified so a contact can add both devices of the person to a group", async () => {
    const { a1, a2 } = await twoDevices();
    const asked = await a2.requestEnrolment();
    await a1.approveEnrolment(asked.code);
    await a2.completeEnrolment();
    const b = await tab(bobBrowser, "bob");
    await provision(b);
    const { groupId } = await b.createGroup("s1");
    const added = await letIn(b, groupId, A);
    expect(added.added).toHaveLength(2);
    await a1.joinWelcomesNow();
    await a2.joinWelcomesNow();
    await b.send(groupId, bytes("to both"));
    expect((await a1.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["to both"]);
    expect((await a2.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["to both"]);
  });

  it("is not approved when the server changed the request: the code the person types matches nothing", async () => {
    const a1 = await tab(aliceBrowser, "alice");
    await provision(a1);
    const second = newBrowser();
    const a2 = await tab(second, "alice");
    await a2.open();
    const asked = await a2.requestEnrolment();
    // the server puts its own ephemeral key in the request it shows the approving device
    const evil = await (await import("@/lib/e2ee/enrol")).newEphemeral();
    const row = db.current.tables.e2eeEnrolment.rows[0];
    const request = (await import("@/lib/e2ee/enrol")).decodeRequest(row.request);
    row.request = Buffer.from(await (await import("@/lib/e2ee/enrol")).encodeRequest({ ...request, ephemeralKey: evil.publicKey }, "AAAA-AAAA-AAAA-AAAA"));
    await expect(a1.approveEnrolment(asked.code)).rejects.toMatchObject({ name: "EnrolmentError" });
    expect(row.answer).toBeNull();
    expect((await logOf(A)).devices).toHaveLength(1);
  });

  it("is not completed from an answer for another identity: the device refuses it", async () => {
    const { a1, a2 } = await twoDevices();
    const asked = await a2.requestEnrolment();
    await a1.approveEnrolment(asked.code);
    const honest = db.current.tables.e2eeEnrolment.rows[0].answer;
    // the server swaps the answer for one that carries an identity of the attacker's
    const { sealAnswer } = await import("@/lib/e2ee/enrol");
    const attacker = await newIdentity();
    const row = db.current.tables.e2eeEnrolment.rows[0];
    const cert = await issueCertificate(attacker, { userId: A, deviceId: "x", deviceKey: new Uint8Array(32), issuedAt: 1 });
    row.answer = Buffer.from(await sealAnswer(row.request, "AAAA-AAAA-AAAA-AAAA", attacker.seed, cert));
    await expect(a2.completeEnrolment()).rejects.toMatchObject({ name: "EnrolmentAnswerError" });
    expect((await a2.open()).state).toBe("pending");
    // and one from somebody who had the code all the same, for an identity that the key log does not name
    row.answer = Buffer.from(await sealAnswer(row.request, asked.code, attacker.seed, cert));
    await expect(a2.completeEnrolment()).rejects.toMatchObject({ name: "RestoreMismatchError" });
    // the answer that was given is good still
    row.answer = honest;
    expect(await a2.completeEnrolment()).toMatchObject({ done: true });
  });
});

describe("a device that is revoked", () => {
  /** Alice's two certified devices, Bob's one, and the group of the server with all three in it. */
  async function threeInAGroup() {
    const a1 = await tab(aliceBrowser, "alice");
    const first = await provision(a1);
    const second = newBrowser();
    const a2 = await tab(second, "alice");
    await a2.open();
    await a1.approveEnrolment((await a2.requestEnrolment()).code);
    await a2.completeEnrolment();
    const lost = (await a2.open()).deviceId;
    const b = await tab(bobBrowser, "bob");
    await provision(b);
    const { groupId } = await a1.createGroup("s1");
    await a1.addDevices(groupId, A);
    await letIn(a1, groupId, B);
    await a2.joinWelcomesNow();
    await b.joinWelcomesNow();
    return { a1, a2, b, groupId, first: first.deviceId, lost };
  }

  it("is listed with the others, and after it is removed the server and the group refuse it", async () => {
    const { a1, a2, b, groupId, first, lost } = await threeInAGroup();
    expect((await a1.devices()).map((d) => [d.deviceId, d.current])).toEqual([[first, true], [lost, false]]);
    expect((await a1.devices()).every((d) => typeof d.addedAt === "string")).toBe(true);

    await a1.revokeDevice(lost);

    expect((await a1.devices()).map((d) => d.deviceId)).toEqual([first]);
    expect((await logOf(A)).devices.map((d) => d.deviceId)).toEqual([first]);
    // the server refuses it, whatever it asks with
    const as = (path: string, body?: object) => routeFetch("alice")(`/api/e2ee${path}`, body ? { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify(body) } : undefined).then((r) => r.status);
    expect(await as(`/groups/${groupId}/messages`, { deviceId: lost, epoch: (await a1.groups())[0].epoch, clientId: crypto.randomUUID(), ciphertext: b64(randomBytes(40)) })).toBe(403);
    expect(await as(`/welcomes?deviceId=${lost}`)).toBe(404);
    expect(await as(`/groups?deviceId=${lost}`)).toBe(404);
    // and it says so itself
    expect((await a2.open()).state).toBe("removed");
    await expect(a2.send(groupId, bytes("from the lost phone"))).rejects.toThrow(/evicted|removed/);
    // the group moved on without it: what is said now is not for its keys
    expect((await a1.groups())[0].devices).not.toContain(lost);
    await a1.send(groupId, bytes("after it was removed"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["after it was removed"]);
    expect((await a2.receive(groupId)).map((m) => str(m.plaintext))).not.toContain("after it was removed");
  });

  it("is still listed, and can be removed, when only the signed list or only the server has let it go", async () => {
    const { a1, first, lost } = await threeInAGroup();
    // the server hides a device that the signed list still names: it is shown, since other people would still accept it
    const row = db.current.tables.e2eeDevice.rows.find((r) => r.id === lost);
    row.revokedAt = new Date();
    expect((await a1.devices()).map((d) => d.deviceId)).toEqual([first, lost]);
    // removing it then is not an error, and takes it out of the list
    await a1.revokeDevice(lost);
    expect((await logOf(A)).devices.map((d) => d.deviceId)).toEqual([first]);
    // the list let it go and the server did not: it is shown until it is removed there too
    row.revokedAt = null;
    expect((await a1.devices()).map((d) => d.deviceId)).toEqual([first, lost]);
    await a1.revokeDevice(lost);
    expect(row.revokedAt).toBeInstanceOf(Date);
    expect((await a1.devices()).map((d) => d.deviceId)).toEqual([first]);
  });

  it("is not the device that is doing the removing", async () => {
    const { a1, first } = await threeInAGroup();
    await expect(a1.revokeDevice(first)).rejects.toThrow(/own device/);
    expect((await logOf(A)).devices).toHaveLength(2);
  });
});

describe("a server that lies to a client", () => {
  async function pair() {
    const a = await tab(aliceBrowser, "alice");
    const b = await tab(bobBrowser, "bob");
    await provision(a);
    const second = await provision(b);
    return { a, b, bobDevice: second.deviceId };
  }

  it("is caught when it hands out a key package of another device (the certificate's key does not match)", async () => {
    const { a, b } = await pair();
    const carol = await tab(newBrowser(), "carol");
    await provision(carol);
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, B);
    void b;
    // The answer to the claim for Bob carries the key package the server holds for Carol's device
    const carolPackage = (await noted("alice")("/api/e2ee/users/" + people.carol.id + "/key-packages/claim", { method: "POST", body: "{}", headers: { origin: "http://localhost" } }).then((r) => r.json())).devices[0].keyPackage as string;
    const lying = await tab(aliceBrowser, "alice", (path, method, response) => {
      if (method === "POST" && path.endsWith(`/users/${B}/key-packages/claim`)) {
        const data = response.data as { devices: { keyPackage: string }[] };
        data.devices[0].keyPackage = carolPackage;
        return { status: 200, data };
      }
    });
    await expect(lying.addDevices(groupId, B)).rejects.toThrow(/another device/);
    expect((await lying.groups())[0].epoch).toBe(0);
  });

  it("is caught when it keeps Bob's device id and swaps in a key package of the attacker's own key: the certificate says another key", async () => {
    const { a, bobDevice } = await pair();
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, B);
    // An attacker device, made as a real engine, publishes a key package under Bob's device id by editing what the server answers.
    const attackerBrowser = newBrowser();
    const attacker = await tab(attackerBrowser, "carol");
    await provision(attacker);
    const claim = await noted("alice")(`/api/e2ee/users/${people.carol.id}/key-packages/claim`, { method: "POST", body: "{}" }).then((r) => r.json());
    const lying = await tab(aliceBrowser, "alice", (path, method, response) => {
      if (method === "POST" && path.endsWith(`/users/${B}/key-packages/claim`)) {
        const data = response.data as { devices: { deviceId: string; keyPackage: string }[] };
        data.devices[0].keyPackage = claim.devices[0].keyPackage;
        return { status: 200, data };
      }
    });
    await expect(lying.addDevices(groupId, B)).rejects.toThrow(/another device|certificate/);
    expect(bobDevice).toBeTruthy();
  });

  it("is caught when it changes the certificate of a device that Bob's signed list names, and nothing is committed", async () => {
    const { a, bobDevice } = await pair();
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, B);
    const attacker = await newIdentity();
    const forged = await issueCertificate(attacker, { userId: B, deviceId: bobDevice, deviceKey: new Uint8Array(32).fill(3), issuedAt: Date.now() });
    for (const certificate of [b64(randomBytes(120)), "AAAA", b64(forged)]) {
      const lying = await tab(aliceBrowser, "alice", (path, method) => {
        if (method === "GET" && path === `/users/${B}/devices`) return { status: 200, data: { devices: [{ deviceId: bobDevice, certificate }] } };
      });
      await expect(lying.addDevices(groupId, B)).rejects.toMatchObject({ name: "IdentityError" });
    }
    expect((await a.groups())[0].epoch).toBe(0);
    expect(db.current.tables.e2eeCommit.rows).toHaveLength(0);
  });

  it("gets no device in that Bob's signed list does not name, whatever certificate it shows for it, and keeps Bob's own out with none", async () => {
    const { a, bobDevice } = await pair();
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, B);
    const invented = "00000000-0000-4000-8000-0000000000aa";
    const claimed: unknown[] = [];
    const lying = await tab(aliceBrowser, "alice", (path, method, response, body) => {
      if (method === "GET" && path === `/users/${B}/devices`) return { status: 200, data: { devices: [{ deviceId: invented, certificate: b64(randomBytes(120)) }, ...(response.data as { devices: unknown[] }).devices] } };
      if (method === "POST" && path.endsWith(`/users/${B}/key-packages/claim`)) claimed.push(body);
    });
    expect(await lying.addDevices(groupId, B)).toMatchObject({ epoch: 1, added: [bobDevice] });
    expect(JSON.stringify(claimed)).not.toContain(invented);
    expect(db.current.tables.e2eeCommit.rows).toHaveLength(1);
  });

  it("is caught when it names a device in a request to add (a pending join) that the person's signed list does not name", async () => {
    const { a, bobDevice } = await pair();
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, B);
    const invented = "00000000-0000-4000-8000-0000000000cc";
    // a device Bob never had, registered by the server itself with a certificate Bob's identity did not sign
    db.current.tables.e2eeDevice.rows.push({ id: invented, userId: B, certificate: Buffer.from(randomBytes(100)), createdAt: new Date(), revokedAt: null });
    await expect(a.addDevices(groupId, B, [invented])).rejects.toMatchObject({ name: "DeviceNotCertifiedError" });
    expect(db.current.tables.e2eeCommit.rows).toHaveLength(0);
    expect((await a.addDevices(groupId, B)).added).toEqual([bobDevice]);
  });

  it("leaves out a device whose certificate is good but that the signed list no longer names (revoked, still listed by the server)", async () => {
    const a = await tab(aliceBrowser, "alice");
    const b1 = await tab(bobBrowser, "bob");
    const first = await provision(b1);
    await provision(a);
    // Bob's second device, certified; then taken out of the list by the log alone (the server's revoke never happened)
    const b2browser = newBrowser();
    const b2 = await tab(b2browser, "bob");
    await b2.open();
    const asked = await b2.requestEnrolment();
    await b1.approveEnrolment(asked.code);
    await b2.completeEnrolment();
    const b2id = (await b2.open()).deviceId;
    const { groupId } = await a.createGroup("s1");
    // the log now lists only the first device; the second is still live on the server
    const keys = await logOf(B);
    await b1.revokeDevice(b2id);
    const row = db.current.tables.e2eeDevice.rows.find((r) => r.id === b2id);
    row.revokedAt = null;
    expect((await logOf(B)).devices.map((d) => d.deviceId)).toEqual([first.deviceId]);
    expect(keys.devices).toHaveLength(2);
    const added = await letIn(a, groupId, B);
    expect(added.added).toEqual([first.deviceId]);
  });

  it("is caught when it shows another identity under a contact: a warning, nothing added, until the change is accepted", async () => {
    const { a, b } = await pair();
    const { groupId } = await a.createGroup("s1");
    const seen = await a.contact(B);
    expect(seen).toMatchObject({ status: "new", verified: false });
    expect(seen.safetyNumber).toMatch(/^(\d{5} ){11}\d{5}$/);
    await letIn(a, groupId, B);

    // the server replaces Bob's log with one the attacker made, with a genesis of their own
    const attacker = await newIdentity();
    const evil = await signLogEntry(attacker, { kind: LOG_KIND.genesis, userId: B, version: 1, devices: [], at: Date.now() });
    const hash = await sha256(LOG_START, evil);
    const rows = db.current.tables.e2eeKeyLogEntry.rows;
    const seq = rows.length + 10;
    db.current.tables.e2eeKeyLogEntry.rows = rows.filter((r) => r.userId !== B);
    db.current.tables.e2eeKeyLogEntry.rows.push({ seq: BigInt(seq), userId: B, prevHash: Buffer.from(LOG_START), entry: Buffer.from(evil), hash: Buffer.from(hash), createdAt: new Date() });

    // Alice's device, which had checked Bob's log before, sees a log that does not continue from what it saw
    await expect(a.contact(B)).rejects.toMatchObject({ name: "IdentityError" });
    await expect(a.addDevices(groupId, B)).rejects.toMatchObject({ name: "IdentityError" });
    void b;
  });

  it("is caught when the log of a contact is replaced and a device that never saw it before meets the new identity under a pinned key", async () => {
    // Carol pinned Bob's identity; Bob then starts over (a legitimate reset): her client warns and refuses until she accepts
    const a = await tab(aliceBrowser, "alice");
    const bBrowser = bobBrowser;
    const b = await tab(bBrowser, "bob");
    await provision(a);
    await provision(b);
    const { groupId } = await a.createGroup("s1");
    const before = await a.contact(B);
    expect(before.status).toBe("new");
    await approve(a, groupId, B);
    // Bob loses everything and starts over, or the server appends a reset of its own: the log is valid and names a new identity
    const attacker = await newIdentity();
    const keys = await logOf(B);
    const evil = await signLogEntry(attacker, { kind: LOG_KIND.reset, userId: B, version: keys.version + 1, devices: [], at: Date.now() });
    const prev = fromB64u(keys.head);
    db.current.tables.e2eeKeyLogEntry.rows.push({ seq: BigInt(999), userId: B, prevHash: Buffer.from(prev), entry: Buffer.from(evil), hash: Buffer.from(await sha256(prev, evil)), createdAt: new Date() });

    const warned = await a.contact(B);
    expect(warned.status).toBe("changed");
    expect(warned.verified).toBe(false);
    expect(warned.safetyNumber).not.toBe(before.safetyNumber);
    expect(warned.previousSafetyNumber).toBe(before.safetyNumber);
    await expect(a.addDevices(groupId, B)).rejects.toMatchObject({ name: "KeyChangedError" });
    expect(db.current.tables.e2eeCommit.rows).toHaveLength(0);
    // the person accepts the new key (after comparing numbers somewhere else): the contact is back to "unchanged", unverified
    await a.acceptKeyChange(B, warned.identityKey);
    expect(await a.contact(B)).toMatchObject({ status: "unchanged", verified: false, safetyNumber: warned.safetyNumber });
  });

  it("can mark a key verified by comparing safety numbers or matching a scan, and a changed key is never reported as verified", async () => {
    const { a } = await pair();
    const c = await a.contact(B);
    expect(await a.scanMatches(B, c.qr)).toBe(true);
    expect(await a.scanMatches(B, c.qr + "x")).toBe(false);
    // the numbers of another key say nothing about this one
    await expect(a.markVerified(B, "another key")).rejects.toMatchObject({ name: "KeyChangedError" });
    expect((await a.contact(B)).verified).toBe(false);
    await a.markVerified(B, c.identityKey);
    expect((await a.contact(B)).verified).toBe(true);
  });

  it("remembers that the person left the comparison for later, for that key only", async () => {
    const { a } = await pair();
    expect(await a.contact(B)).toMatchObject({ verified: false, deferred: false });
    await a.deferVerification(B, (await a.contact(B)).identityKey);
    expect(await a.contact(B)).toMatchObject({ verified: false, deferred: true });
    // a key accepted after a change is a new key: it is asked about again
    await a.acceptKeyChange(B, (await a.contact(B)).identityKey);
    expect(await a.contact(B)).toMatchObject({ deferred: false });
  });

  it("refuses to send to a group that holds a device no signed list stands behind", async () => {
    const { a, b } = await pair();
    const { groupId } = await a.createGroup("s1");
    await letIn(a, groupId, B);
    // the server tells Bob that Alice's device belongs to nobody he can check
    const bobFresh = await tab(bobBrowser, "bob", (path, method, response) => {
      if (method === "GET" && path === `/groups/${groupId}`) {
        const data = response.data as { devices: { deviceId: string; userId: string }[] };
        return { status: 200, data: { ...data, devices: data.devices.map((d) => (d.userId === A ? { ...d, userId: people.carol.id } : d)) } };
      }
    });
    await bobFresh.joinWelcomesNow();
    await expect(bobFresh.send(groupId, bytes("to whom?"))).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
    expect((await bobFresh.groups())[0].unverified).toHaveLength(1);
    // nothing was sent, and nothing is left waiting to go out later
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);
    await expect(bobFresh.receive(groupId)).resolves.toEqual([]);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);
    // and with the honest server's answer it is sent
    expect((await b.send(groupId, bytes("again"))).seq).toBeGreaterThan(0);
    void b;
  });

  it("is caught by a device whose own log names another identity than the one it holds", async () => {
    const a = await tab(aliceBrowser, "alice");
    await provision(a);
    const attacker = await newIdentity();
    const keys = await logOf(A);
    const evil = await signLogEntry(attacker, { kind: LOG_KIND.reset, userId: A, version: keys.version + 1, devices: [], at: Date.now() });
    const prev = fromB64u(keys.head);
    db.current.tables.e2eeKeyLogEntry.rows.push({ seq: BigInt(500), userId: A, prevHash: Buffer.from(prev), entry: Buffer.from(evil), hash: Buffer.from(await sha256(prev, evil)), createdAt: new Date() });
    await expect(a.open()).rejects.toMatchObject({ name: "IdentityReplacedError" });
  });
});

