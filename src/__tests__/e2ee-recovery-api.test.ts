// @vitest-environment node
// The recovery and enrolment routes under /api/e2ee, on the real routes with the in-memory database: the blob is stored only with the
// acknowledgement, released only to a session with a fresh proof of the second factor and the right proof of the recovery key, the
// tenth wrong proof locks it, a passkey's wrap rides with the blob, and an enrolment request is answered once and announced on the
// user stream.
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, noise, people, session } from "./e2ee-helpers";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));
const stepUp = vi.hoisted(() => ({ fresh: true, calls: 0 }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));
// The ten-minute rule is tested for itself by second-factor-gate.test.ts; here it is a switch: fresh, or 403 reverification_required.
vi.mock("@/lib/second-factor/gate", () => ({
  requireFreshProof: vi.fn(async () => {
    stepUp.calls += 1;
    return stepUp.fresh ? null : NextResponse.json({ error: "reverification_required" }, { status: 403 });
  }),
}));

import * as recovery from "@/app/api/e2ee/recovery/route";
import * as release from "@/app/api/e2ee/recovery/blob/route";
import * as passkeyWrap from "@/app/api/e2ee/recovery/passkeys/[passkeyId]/route";
import * as enrolments from "@/app/api/e2ee/enrolments/route";
import * as enrolment from "@/app/api/e2ee/enrolments/[id]/route";
import * as approve from "@/app/api/e2ee/enrolments/[id]/approve/route";
import { ENROLMENT_ANSWER_MAX_BYTES, ENROLMENT_REQUEST_MAX_BYTES, ENROLMENT_TTL_MS, MAX_PENDING_ENROLMENTS, RECOVERY_LOCK_MS, RECOVERY_MAX_WRONG, RECOVERY_RATE } from "@/lib/e2ee-server/limits";

const BASE = "http://localhost/api/e2ee";
const proof = randomBytes(32);
const otherProof = randomBytes(32);
const blobBytes = randomBytes(120);
const goodBody = { blob: b64(blobBytes), proof: b64(proof), acknowledged: true };

const store = (who: "alice" | "bob" = "alice", body: unknown = goodBody) => call(recovery.POST, who, { method: "POST", url: `${BASE}/recovery`, body });
const open = (who: "alice" | "bob" = "alice", body: unknown = { proof: b64(proof) }) => call(release.POST, who, { method: "POST", url: `${BASE}/recovery/blob`, body });

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  stepUp.fresh = true;
  stepUp.calls = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("storing the secret-storage blob", () => {
  it("refuses it without the acknowledgement, in every way it can be left out, and stores nothing", async () => {
    for (const body of [{ blob: goodBody.blob, proof: goodBody.proof }, { ...goodBody, acknowledged: false }, { ...goodBody, acknowledged: "true" }, { ...goodBody, acknowledged: 1 }, { ...goodBody, acknowledged: null }]) {
      const r = await store("alice", body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.data.error).toBe("acknowledgement_required");
    }
    expect(db.current.tables.e2eeRecovery.rows).toHaveLength(0);
  });

  it("stores the blob and only the hash of the proof, and says when it was acknowledged", async () => {
    const r = await store();
    expect(r.status).toBe(201);
    const row = db.current.tables.e2eeRecovery.rows[0];
    expect(Buffer.from(row.blob).equals(blobBytes)).toBe(true);
    expect(Buffer.from(row.verifier).equals(proof)).toBe(false);
    expect(row.verifier).toHaveLength(32);
    expect(Buffer.from(row.verifier).toString("hex")).not.toBe(proof.toString("hex"));
    expect(row.acknowledgedAt).toBeInstanceOf(Date);
    const status = await call(recovery.GET, "alice", { url: `${BASE}/recovery` });
    expect(status.data).toMatchObject({ enrolled: true, lockedUntil: null, passkeys: [] });
    expect((await call(recovery.GET, "bob", { url: `${BASE}/recovery` })).data).toMatchObject({ enrolled: false, acknowledgedAt: null });
  });

  it("asks for a fresh proof of the second factor, before anything is read or stored", async () => {
    stepUp.fresh = false;
    const r = await store();
    expect(r.status).toBe(403);
    expect(r.data.error).toBe("reverification_required");
    expect(db.current.tables.e2eeRecovery.rows).toHaveLength(0);
  });

  it("checks the size and the form of what it is sent", async () => {
    expect((await store("alice", { ...goodBody, blob: b64(noise(3000)) })).status).toBe(400);
    expect((await store("alice", { ...goodBody, proof: b64(noise(31)) })).status).toBe(400);
    expect((await store("alice", { ...goodBody, extra: 1 })).status).toBe(400);
    expect((await store("alice", { ...goodBody, blob: "not base64url!" })).status).toBe(400);
  });

  it("answers 401 to nobody and 404 while the switch is off", async () => {
    expect((await call(recovery.POST, undefined, { method: "POST", url: `${BASE}/recovery`, body: goodBody })).status).toBe(401);
    vi.stubEnv("E2EE_ENABLED", "false");
    expect((await store()).status).toBe(404);
    expect((await open()).status).toBe(404);
  });

  it("replacing it (a new recovery key) clears the wrong tries and the lock, and the passkey wraps of the old key", async () => {
    await store();
    db.current.tables.e2eeRecovery.rows[0].failedAttempts = 4;
    db.current.tables.passkey.rows.push({ id: "pk1", userId: people.alice.id, credentialId: "cred-1", prfEnabled: true });
    expect((await call(passkeyWrap.PUT, "alice", { method: "PUT", url: `${BASE}/x`, params: { passkeyId: "pk1" }, body: { wrap: b64(noise(90)), proof: b64(noise(32)) } })).status).toBe(201);
    const next = randomBytes(32);
    expect((await store("alice", { blob: b64(noise(100)), proof: b64(next), acknowledged: true })).status).toBe(201);
    expect(db.current.tables.e2eeRecovery.rows).toHaveLength(1);
    expect(db.current.tables.e2eeRecovery.rows[0].failedAttempts).toBe(0);
    expect(db.current.tables.e2eeRecoveryPasskey.rows).toHaveLength(0);
    expect((await open("alice", { proof: b64(proof) })).status).toBe(403);
    expect((await open("alice", { proof: b64(next) })).status).toBe(200);
  });
});

describe("releasing the blob", () => {
  beforeEach(async () => {
    await store();
  });

  it("gives the blob to the right proof and refuses a wrong one", async () => {
    const ok = await open();
    expect(ok.status).toBe(200);
    expect(Buffer.from(ok.data.blob, "base64url").equals(blobBytes)).toBe(true);
    const wrong = await open("alice", { proof: b64(otherProof) });
    expect(wrong.status).toBe(403);
    expect(wrong.data).toEqual({ error: "invalid_proof" });
    expect(JSON.stringify(wrong.data)).not.toContain(blobBytes.toString("base64url"));
  });

  it("is refused to a session whose proof of the second factor is not fresh, without counting a try", async () => {
    stepUp.fresh = false;
    const r = await open();
    expect(r).toMatchObject({ status: 403, data: { error: "reverification_required" } });
    expect(db.current.tables.e2eeRecovery.rows[0].failedAttempts).toBe(0);
    expect(stepUp.calls).toBeGreaterThan(0);
    stepUp.fresh = true;
    expect((await open()).status).toBe(200);
  });

  it("is for the person whose it is: someone else's recovery is not there to open", async () => {
    expect((await open("bob")).status).toBe(404);
    expect((await open("bob", { proof: b64(proof) })).data.error).toBe("There is no recovery set up");
  });

  it("locks after ten wrong proofs in a row, and then refuses the right one too", async () => {
    for (let i = 1; i <= RECOVERY_MAX_WRONG; i++) {
      const r = await open("alice", { proof: b64(randomBytes(32)) });
      // the tenth is the one that sets the lock, and is answered by it
      expect(r.status, `try ${i}`).toBe(i < RECOVERY_MAX_WRONG ? 403 : 429);
    }
    const row = db.current.tables.e2eeRecovery.rows[0];
    expect(row.lockedUntil).toBeInstanceOf(Date);
    const locked = await open("alice", { proof: b64(proof) });
    expect(locked.status).toBe(429);
    expect(locked.data).toMatchObject({ error: "locked" });
    expect(locked.data.retryAfterSeconds).toBeGreaterThan(RECOVERY_LOCK_MS / 1000 - 5);
    expect(locked.headers.get("retry-after")).toBe(String(locked.data.retryAfterSeconds));
    const status = await call(recovery.GET, "alice", { url: `${BASE}/recovery` });
    expect(status.data.lockedUntil).toBe(locked.data.retryAt);
  });

  it("nine wrong proofs and then the right one still open it, and the count starts again", async () => {
    for (let i = 0; i < RECOVERY_MAX_WRONG - 1; i++) expect((await open("alice", { proof: b64(randomBytes(32)) })).status).toBe(403);
    expect((await open()).status).toBe(200);
    expect(db.current.tables.e2eeRecovery.rows[0].failedAttempts).toBe(0);
    for (let i = 0; i < RECOVERY_MAX_WRONG - 1; i++) expect((await open("alice", { proof: b64(randomBytes(32)) })).status).toBe(403);
    expect((await open()).status).toBe(200);
  });

  it("opens again when the lock has run out", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
    for (let i = 0; i < RECOVERY_MAX_WRONG; i++) await open("alice", { proof: b64(randomBytes(32)) });
    expect((await open()).status).toBe(429);
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z").getTime() + RECOVERY_LOCK_MS + 1000);
    expect((await open()).status).toBe(200);
  });

  it("gives requests made at the same moment no more than ten looks between them", async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => open("alice", { proof: b64(randomBytes(32)) })));
    const looked = results.filter((r) => r.status === 403).length;
    expect(looked).toBeLessThanOrEqual(RECOVERY_MAX_WRONG);
    expect(results.filter((r) => r.status === 429)).toHaveLength(25 - looked);
    expect((await open()).status).toBe(429);
  });

  it("is rate limited whatever the proofs are", async () => {
    // right proofs clear the count each time, so only the rate limit can stop these
    let last = 0;
    for (let i = 0; i < RECOVERY_RATE.max + 1; i++) last = (await open()).status;
    expect(last).toBe(429);
    const r = await open();
    expect(r.data.error).not.toBe("locked");
  });

  it("releases a passkey's wrap with the blob, for that passkey's proof only, and a wrong one counts toward the same lock", async () => {
    db.current.tables.passkey.rows.push({ id: "pk1", userId: people.alice.id, credentialId: "cred-1", prfEnabled: true });
    const wrap = randomBytes(80);
    const passkeyProof = randomBytes(32);
    const put = await call(passkeyWrap.PUT, "alice", { method: "PUT", url: `${BASE}/x`, params: { passkeyId: "pk1" }, body: { wrap: b64(wrap), proof: b64(passkeyProof) } });
    expect(put.status).toBe(201);
    expect((await call(recovery.GET, "alice", { url: `${BASE}/recovery` })).data.passkeys).toEqual([{ passkeyId: "pk1", credentialId: "cred-1" }]);

    const ok = await open("alice", { proof: b64(passkeyProof), passkeyId: "pk1" });
    expect(ok.status).toBe(200);
    expect(Buffer.from(ok.data.wrap, "base64url").equals(wrap)).toBe(true);
    expect(Buffer.from(ok.data.blob, "base64url").equals(blobBytes)).toBe(true);
    // the recovery key's proof is not the passkey's
    expect((await open("alice", { proof: b64(proof), passkeyId: "pk1" })).status).toBe(403);
    expect((await open("alice", { proof: b64(passkeyProof) })).status).toBe(403);
    // an unknown passkey is a wrong try
    expect((await open("alice", { proof: b64(passkeyProof), passkeyId: "nope" })).status).toBe(403);
    for (let i = 0; i < RECOVERY_MAX_WRONG; i++) await open("alice", { proof: b64(randomBytes(32)), passkeyId: "pk1" });
    expect((await open("alice", { proof: b64(passkeyProof), passkeyId: "pk1" })).status).toBe(429);
  });
});

describe("a passkey's wrap", () => {
  beforeEach(async () => {
    await store();
    db.current.tables.passkey.rows.push({ id: "pk1", userId: people.alice.id, credentialId: "cred-1", prfEnabled: true }, { id: "pk2", userId: people.alice.id, prfEnabled: false }, { id: "pk3", userId: people.bob.id, prfEnabled: true });
  });
  const put = (id: string, who: "alice" | "bob" = "alice") => call(passkeyWrap.PUT, who, { method: "PUT", url: `${BASE}/x`, params: { passkeyId: id }, body: { wrap: b64(noise(80)), proof: b64(noise(32)) } });

  it("is for a passkey of the person that offered the PRF extension", async () => {
    expect((await put("pk1")).status).toBe(201);
    expect((await put("pk2")).status).toBe(409);
    expect((await put("pk2")).data.error).toBe("passkey_without_prf");
    expect((await put("pk3")).status).toBe(404);
    expect((await put("nope")).status).toBe(404);
  });

  it("needs a recovery set up and a fresh proof, and can be taken away", async () => {
    stepUp.fresh = false;
    expect((await put("pk1")).status).toBe(403);
    stepUp.fresh = true;
    expect((await put("pk1", "bob")).status).toBe(404);
    db.current.tables.passkey.rows.push({ id: "pk4", userId: people.bob.id, prfEnabled: true });
    expect((await put("pk4", "bob")).data.error).toBe("no_recovery");
    expect((await put("pk1")).status).toBe(201);
    const gone = await call(passkeyWrap.DELETE, "alice", { method: "DELETE", url: `${BASE}/x`, params: { passkeyId: "pk1" } });
    expect(gone.status).toBe(200);
    expect((await call(passkeyWrap.DELETE, "alice", { method: "DELETE", url: `${BASE}/x`, params: { passkeyId: "pk1" } })).status).toBe(404);
  });
});

describe("enrolment requests", () => {
  const request = () => b64(noise(160));
  const ask = (who: "alice" | "bob" = "alice", body: unknown = { request: request() }) => call(enrolments.POST, who, { method: "POST", url: `${BASE}/enrolments`, body });
  const list = (who: "alice" | "bob" = "alice") => call(enrolments.GET, who, { url: `${BASE}/enrolments` });
  const answer = (id: string, who: "alice" | "bob" = "alice", body: unknown = { answer: b64(noise(300)) }) => call(approve.POST, who, { method: "POST", url: `${BASE}/x`, params: { id }, body });

  it("is made with a fresh proof, listed for the person alone, and announced on their stream", async () => {
    const heard: DirectEvent[] = [];
    const stop = subscribeUser(people.alice.id, (e) => heard.push(e));
    const heardByBob: DirectEvent[] = [];
    const stopBob = subscribeUser(people.bob.id, (e) => heardByBob.push(e));
    stepUp.fresh = false;
    expect((await ask()).status).toBe(403);
    stepUp.fresh = true;
    const r = await ask();
    expect(r.status).toBe(201);
    expect(heard).toEqual([{ type: "e2ee.enrolment.requested", id: r.data.id }]);
    expect(heardByBob).toEqual([]);
    expect((await list()).data.enrolments).toHaveLength(1);
    expect((await list("bob")).data.enrolments).toEqual([]);
    stop();
    stopBob();
  });

  it("is answered once, by the person, with a fresh proof, and the requester reads the answer", async () => {
    const id = (await ask()).data.id as string;
    const waiting = await call(enrolment.GET, "alice", { url: `${BASE}/x`, params: { id } });
    expect(waiting.data).toEqual({ approved: false });
    stepUp.fresh = false;
    expect((await answer(id)).status).toBe(403);
    stepUp.fresh = true;
    expect((await answer(id, "bob")).status).toBe(404);
    const heard: DirectEvent[] = [];
    const stop = subscribeUser(people.alice.id, (e) => heard.push(e));
    expect((await answer(id)).status).toBe(200);
    expect(heard).toEqual([{ type: "e2ee.enrolment.approved", id }]);
    stop();
    expect((await answer(id)).status).toBe(404);
    const done = await call(enrolment.GET, "alice", { url: `${BASE}/x`, params: { id } });
    expect(done.data.approved).toBe(true);
    expect(typeof done.data.answer).toBe("string");
    expect((await list()).data.enrolments).toEqual([]);
    expect((await call(enrolment.GET, "bob", { url: `${BASE}/x`, params: { id } })).status).toBe(404);
    expect((await call(enrolment.DELETE, "alice", { method: "DELETE", url: `${BASE}/x`, params: { id } })).status).toBe(200);
  });

  it("lives ten minutes, and is not answered after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
    const id = (await ask()).data.id as string;
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z").getTime() + ENROLMENT_TTL_MS + 1000);
    expect((await list()).data.enrolments).toEqual([]);
    expect((await answer(id)).status).toBe(404);
    expect((await call(enrolment.GET, "alice", { url: `${BASE}/x`, params: { id } })).status).toBe(404);
  });

  it("is held to a few waiting at once, and to sizes", async () => {
    for (let i = 0; i < MAX_PENDING_ENROLMENTS; i++) expect((await ask()).status).toBe(201);
    expect((await ask()).status).toBe(409);
    expect((await ask("bob")).status).toBe(201);
    expect((await ask("bob", { request: b64(noise(ENROLMENT_REQUEST_MAX_BYTES + 1)) })).status).toBe(400);
    const id = (await ask("bob")).data.id as string;
    expect((await answer(id, "bob", { answer: b64(noise(ENROLMENT_ANSWER_MAX_BYTES + 1)) })).status).toBe(400);
  });
});
