// @vitest-environment node
// A report of an end-to-end encrypted direct message, on the real wasm engine, the real /api/e2ee routes and the real
// /api/reports route over the in-memory database. The reporter's device hands over the message as its sender signed it and the
// sender's key log; the server verifies both against its own log, stores a commitment and the evidence for 90 days, and keeps no
// copy of the text beside them. A forged report fails, a report of a message the sender has since deleted still verifies, and
// the queue is read by the same people as any report of a direct message.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { createFakeSafetyTables } from "./fake-safety-db";
import { people, session } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { Vault } from "@/lib/e2ee/vault";
import type { ReportEvidence } from "@/lib/e2ee/dm";
import { encodeBody, DM_DOMAIN, signedBytes } from "@/lib/e2ee/dm-protocol";
import { fromB64u, toB64u } from "@/lib/e2ee/bytes";
import { identityFromSeed, sign, signLogEntry, LOG_KIND, LOG_START, sha256 } from "@/lib/e2ee/identity";

const world = vi.hoisted(() => ({
  e2ee: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb>,
  safety: null as unknown as ReturnType<typeof import("./fake-safety-db").createFakeSafetyTables>,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get: (_target, key) => {
        if (key === "report" || key === "userBlock") return (world.safety.models as never)[key];
        return (world.e2ee.prisma as never)[key];
      },
    },
  ),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));
vi.mock("@/lib/direct", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/direct")>()),
  mayMessage: async (a: string, b: string) => {
    const servers = (id: string) => world.e2ee.tables.member.rows.filter((m) => m.userId === id).map((m) => m.serverId);
    return servers(a).some((s) => servers(b).includes(s));
  },
}));

import { POST as FILE } from "@/app/api/reports/route";
import { loadQueue, purgeReportEvidence } from "@/lib/reports";
import { REPORT_EVIDENCE_DAYS, commitmentOf, evidenceText } from "@/lib/e2ee-server/report-evidence";
import { call, type Who } from "./e2ee-helpers";

const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;
const CONVERSATION = "11111111-1111-4111-8111-111111111111";
const DAY = 24 * 60 * 60 * 1000;

let aliceBrowser: Browser;
let bobBrowser: Browser;

beforeEach(() => {
  world.e2ee = createFakeE2eeDb();
  world.safety = createFakeSafetyTables();
  vi.stubEnv("E2EE_ENABLED", "true");
  world.e2ee.tables.member.rows.push(
    { id: "m1", userId: A, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: B, serverId: "s1", role: "GUEST" },
    { id: "m3", userId: C, serverId: "s1", role: "GUEST" },
  );
  const [one, two] = [A, B].sort();
  world.e2ee.tables.conversation.rows.push({ id: CONVERSATION, userOneId: one, userTwoId: two }, { id: "conv-ac", userOneId: A, userTwoId: C });
  aliceBrowser = newBrowser();
  bobBrowser = newBrowser();
});
afterEach(() => vi.unstubAllEnvs());

async function device(browser: Browser, who: "alice" | "bob"): Promise<E2eeEngine> {
  return Engine.create({ enabled: true, profile: who, Mls: await loadModule(), store: browser.store, vault: new Vault(browser.keys), locks: browser.locks, api: new E2eeApi(routeFetch(who)) });
}

async function pair() {
  const a = await device(aliceBrowser, "alice");
  const b = await device(bobBrowser, "bob");
  await provision(a);
  await provision(b);
  await a.dm.open(CONVERSATION, B);
  await b.dm.open(CONVERSATION, A);
  return { a, b };
}

const body = (who: Who | undefined, conversationId: string, evidence: unknown, extra: Record<string, unknown> = {}) =>
  call(FILE, who, { method: "POST", url: "http://localhost/api/reports", body: { kind: "e2eeMessage", conversationId, evidence, reason: "HARASSMENT", ...extra } });

/** The queue the way the site's owner reads it: the same function as the page, with the people joined as the database would. */
async function queue() {
  const raw = world.safety.models.report.findMany;
  const person = (id: unknown) => Object.values(people).find((p) => p.id === id) ?? null;
  world.safety.models.report.findMany = (async (args: never) => (await raw(args)).map((r) => ({ ...r, reporter: person(r.reporterId), handledBy: null, targetUser: person(r.targetUserId) }))) as never;
  try {
    return await loadQueue({ serverId: null }, "u-site-owner", false);
  } finally {
    world.safety.models.report.findMany = raw;
  }
}

describe("reporting an encrypted message", () => {
  it("is filed from what the device holds: the server verifies it, keeps the evidence and a commitment, and no copy of the text", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "you are a worthless little man" });
    await b.dm.receive(CONVERSATION);
    const evidence = await b.dm.reportEvidence(CONVERSATION, sent.id);
    expect(evidence).toMatchObject({ senderId: A });

    const filed = await body("bob", CONVERSATION, evidence, { note: "again" });
    expect(filed.status, JSON.stringify(filed.data)).toBe(201);
    expect(Object.keys(filed.data)).toEqual(["report"]);

    const [row] = world.safety.reports;
    expect(row).toMatchObject({ reporterId: B, targetUserId: A, serverId: null, e2eeMessageId: sent.id, note: "again" });
    // The evidence is kept for 90 days from the report, and the commitment is the hash of what was signed and the log's head
    expect(row.evidence).toBeInstanceOf(Buffer);
    expect((row.evidenceExpiresAt as Date).getTime() - Date.now()).toBeGreaterThan(REPORT_EVIDENCE_DAYS * DAY - 60_000);
    expect((row.evidenceExpiresAt as Date).getTime() - Date.now()).toBeLessThanOrEqual(REPORT_EVIDENCE_DAYS * DAY);
    const last = evidence.keyLog[evidence.keyLog.length - 1];
    expect((row.commitment as Buffer).equals(commitmentOf(evidence.groupId, A, fromB64u(evidence.content), fromB64u(evidence.signature), fromB64u(last.hash)))).toBe(true);
    expect(evidenceText(row.evidence as Buffer)).toBe("you are a worthless little man");
  });

  it("is read by the site's owner by the same rule as any report of a direct message, with the text from the evidence", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "a threat in the conversation" });
    await b.dm.receive(CONVERSATION);
    expect((await body("bob", CONVERSATION, await b.dm.reportEvidence(CONVERSATION, sent.id))).status).toBe(201);
    const rows = await queue();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "message", text: "a threat in the conversation", reporter: people.bob.name });
    expect(rows[0].evidenceExpired).toBeUndefined();
    // A report about the reader is never in their queue, as for every other report
    const own = await loadQueue({ serverId: null }, A, false);
    expect(own).toHaveLength(0);
  });

  it("reads an edited message as the sender last signed it", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "first version" });
    await a.dm.edit(CONVERSATION, sent.id, "second version, worse");
    await b.dm.receive(CONVERSATION);
    const filed = await body("bob", CONVERSATION, await b.dm.reportEvidence(CONVERSATION, sent.id));
    expect(filed.status).toBe(201);
    expect(evidenceText(world.safety.reports[0].evidence as Buffer)).toBe("second version, worse");
  });

  it("still verifies when the sender has deleted the message since, and when the server holds no ciphertext of it", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "something I will take back" });
    await b.dm.receive(CONVERSATION);
    const evidence = await b.dm.reportEvidence(CONVERSATION, sent.id);
    await a.dm.remove(CONVERSATION, sent.id);
    await b.dm.receive(CONVERSATION);
    // On the reporter's own screen it is gone now, so a report made after is refused by the device; the one made before stands
    await expect(b.dm.reportEvidence(CONVERSATION, sent.id)).rejects.toThrow(/not in this conversation/);
    world.e2ee.tables.e2eeMessage.rows.length = 0;
    const filed = await body("bob", CONVERSATION, evidence);
    expect(filed.status, JSON.stringify(filed.data)).toBe(201);
    expect(evidenceText(world.safety.reports[0].evidence as Buffer)).toBe("something I will take back");
  });

  it("answers the same report twice with the first, and says 200", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "once" });
    await b.dm.receive(CONVERSATION);
    const evidence = await b.dm.reportEvidence(CONVERSATION, sent.id);
    const first = await body("bob", CONVERSATION, evidence);
    const second = await body("bob", CONVERSATION, evidence);
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(second.data.report.id).toBe(first.data.report.id);
    expect(world.safety.reports).toHaveLength(1);
  });

  it("is another report than one of the person: neither swallows the other while both are open", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "about this message" });
    await b.dm.receive(CONVERSATION);
    const evidence = await b.dm.reportEvidence(CONVERSATION, sent.id);
    const person = () => call(FILE, "bob", { method: "POST", url: "http://localhost/api/reports", body: { kind: "user", userId: A, reason: "THREATS" } });

    const message = await body("bob", CONVERSATION, evidence);
    const first = await person();
    expect([message.status, first.status]).toEqual([201, 201]);
    expect(first.data.report.id).not.toBe(message.data.report.id);
    expect(world.safety.reports.map((r) => [r.reason, r.e2eeMessageId])).toEqual([["HARASSMENT", sent.id], ["THREATS", null]]);

    // Each one filed again is answered with its own
    const [again, personAgain] = [await body("bob", CONVERSATION, evidence), await person()];
    expect([again.status, personAgain.status]).toEqual([200, 200]);
    expect(again.data.report.id).toBe(message.data.report.id);
    expect(personAgain.data.report.id).toBe(first.data.report.id);
    expect(world.safety.reports).toHaveLength(2);
  });
});

describe("a forged report", () => {
  async function filed() {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "what Alice really wrote" });
    await b.dm.receive(CONVERSATION);
    return { a, b, evidence: await b.dm.reportEvidence(CONVERSATION, sent.id) };
  }
  const refused = (r: { status: number; data: { error?: string } }, text: RegExp) => {
    expect(r.status).toBe(400);
    expect(r.data.error).toMatch(text);
    expect(world.safety.reports).toHaveLength(0);
  };

  it("fails when the words were changed after the sender signed them", async () => {
    const { evidence } = await filed();
    const original = JSON.parse(Buffer.from(fromB64u(evidence.content)).toString("utf8"));
    const forged = toB64u(encodeBody({ ...original, text: "what Alice never wrote" }));
    refused(await body("bob", CONVERSATION, { ...evidence, content: forged }), /signature does not match/);
  });

  it("fails when the reporter signs a message of their own and puts the other person's name on it", async () => {
    const { b, evidence } = await filed();
    const content = encodeBody({ k: "msg", id: randomUUID(), ts: Date.now(), text: "Alice says: I hate you all" });
    const { signature } = await b.attest(evidence.groupId, content);
    refused(await body("bob", CONVERSATION, { ...evidence, content: toB64u(content), signature: toB64u(signature) }), /signature does not match/);
  });

  it("fails when the reporter brings a key log of their own making for the sender", async () => {
    const { evidence } = await filed();
    const key = await identityFromSeed(new Uint8Array(32).fill(7));
    const entry = await signLogEntry(key, { kind: LOG_KIND.genesis, userId: A, version: 1, devices: [], at: Date.now() });
    const content = encodeBody({ k: "msg", id: randomUUID(), ts: Date.now(), text: "made up, signed by a key the server never saw" });
    const signature = await sign(key, DM_DOMAIN, signedBytes(evidence.groupId, content));
    const forged: ReportEvidence = {
      ...evidence,
      content: toB64u(content),
      signature: toB64u(signature),
      keyLog: [{ seq: 1, prevHash: toB64u(LOG_START), entry: toB64u(entry), hash: toB64u(await sha256(LOG_START, entry)) }],
    };
    refused(await body("bob", CONVERSATION, forged), /key log is not the one this person has/);
  });

  it("fails for a message from another conversation's group, from a sender who is not the other person, or a cut key log", async () => {
    const { evidence } = await filed();
    refused(await body("bob", CONVERSATION, { ...evidence, groupId: randomUUID() }), /not from this conversation/);
    refused(await body("bob", CONVERSATION, { ...evidence, senderId: C }), /not from the other person/);
    refused(await body("bob", CONVERSATION, { ...evidence, keyLog: [] }), /Not valid|too small|at least/i);
  });

  it("fails for a kind of message that is not a message (a deletion or a reaction)", async () => {
    const { a, evidence } = await filed();
    const content = encodeBody({ k: "del", id: randomUUID(), ts: 1 });
    const { signature } = await a.attest(evidence.groupId, content);
    refused(await body("bob", CONVERSATION, { ...evidence, content: toB64u(content), signature: toB64u(signature) }), /Only a message can be reported/);
  });

  it("cannot be filed against oneself, by a third person, with the switch off or by nobody", async () => {
    const { evidence } = await filed();
    const own = await body("alice", CONVERSATION, evidence);
    expect(own.status).toBe(400);
    expect((await body("carol", CONVERSATION, evidence)).status).toBe(404);
    expect((await body("bob", "conv-ac", evidence)).status).toBe(404);
    expect((await body(undefined, CONVERSATION, evidence)).status).toBe(401);
    vi.stubEnv("E2EE_ENABLED", "false");
    expect((await body("bob", CONVERSATION, evidence)).status).toBe(404);
    expect(world.safety.reports).toHaveLength(0);
  });
});

describe("the device", () => {
  it("does not report a message of its own person's", async () => {
    const { a } = await pair();
    const mine = await a.dm.send(CONVERSATION, { text: "mine" });
    await expect(a.dm.reportEvidence(CONVERSATION, mine.id)).rejects.toThrow(/own message/);
  });
});

describe("retention", () => {
  it("deletes the evidence after 90 days and keeps the report, its reason and its commitment", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "keep me ninety days" });
    await b.dm.receive(CONVERSATION);
    await body("bob", CONVERSATION, await b.dm.reportEvidence(CONVERSATION, sent.id));
    const [row] = world.safety.reports;
    const commitment = Buffer.from(row.commitment as Buffer);

    expect(await purgeReportEvidence(new Date(Date.now() + 89 * DAY))).toBe(0);
    expect(row.evidence).not.toBeNull();
    expect(await purgeReportEvidence(new Date(Date.now() + 91 * DAY))).toBe(1);
    expect(row.evidence).toBeNull();
    expect((row.commitment as Buffer).equals(commitment)).toBe(true);
    expect(row.reason).toBe("HARASSMENT");

    const rows = await queue();
    expect(rows[0]).toMatchObject({ text: null, evidenceExpired: true });
    // Nothing of the text is left in what the database holds of the report
    expect(JSON.stringify(row, (_k, v) => (v instanceof Buffer ? v.toString("utf8") : v))).not.toContain("ninety");
  });

  it("does not show evidence that is past its date even before the clean-up has run", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "overdue" });
    await b.dm.receive(CONVERSATION);
    await body("bob", CONVERSATION, await b.dm.reportEvidence(CONVERSATION, sent.id));
    world.safety.reports[0].evidenceExpiresAt = new Date(Date.now() - 1000);
    expect((await queue())[0]).toMatchObject({ text: null, evidenceExpired: true });
  });
});

describe("the request", () => {
  it("is refused with a body that holds anything but the fields it names", async () => {
    const { a, b } = await pair();
    const sent = await a.dm.send(CONVERSATION, { text: "x" });
    await b.dm.receive(CONVERSATION);
    const evidence = await b.dm.reportEvidence(CONVERSATION, sent.id);
    const r = await body("bob", CONVERSATION, { ...evidence, text: "the server may as well take my word for it" });
    expect(r.status).toBe(400);
    expect(world.safety.reports).toHaveLength(0);
  });
});
