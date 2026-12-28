// @vitest-environment node
// How long the server keeps encrypted commits and messages: until every device that may still read them has fetched them, and
// never less than 30 days. Each device says how far it has come (a cursor per device and group); a daily job deletes what all
// of them have passed. On the real engine (the OpenMLS module) and the real /api/e2ee routes over the in-memory database.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { call, people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser } from "./e2ee-browser-fakes";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

import { routeFetch } from "./e2ee-route-fetch";
import { CIPHERTEXT_FLOOR_DAYS } from "@/lib/e2ee-server/limits";
import { pruneEncrypted, startEncryptedPrune } from "@/lib/e2ee-server/prune";
import * as cursorRoute from "@/app/api/e2ee/groups/[groupId]/cursor/route";

const SERVER = "s1";
const DAY = 24 * 60 * 60_000;
/** A moment at which everything written by the test is older than the floor. */
const later = () => new Date(Date.now() + (CIPHERTEXT_FLOOR_DAYS + 1) * DAY);

const browsers: Record<string, Browser> = {};
const tabs: Record<string, ReturnType<typeof openTab>> = {};
const tab = (who: Who) =>
  (tabs[who] ??= (async () => {
    const engine = await openTab((browsers[who] ??= newBrowser()), routeFetch(who), { profile: who });
    await provision(engine);
    return engine;
  })());

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  for (const key of Object.keys(browsers)) delete browsers[key];
  for (const key of Object.keys(tabs)) delete tabs[key];
  db.current.tables.member.rows.push(
    { id: "m1", userId: people.alice.id, serverId: SERVER, role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: SERVER, role: "GUEST" },
    { id: "m3", userId: people.carol.id, serverId: SERVER, role: "GUEST" },
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const id = (who: Who) => people[who].id;
const seqs = (groupId: string) => db.current.tables.e2eeMessage.rows.filter((m) => m.groupId === groupId).map((m) => Number(m.seq)).sort((a, b) => a - b);
const epochs = (groupId: string) => db.current.tables.e2eeCommit.rows.filter((c) => c.groupId === groupId).map((c) => Number(c.epoch)).sort((a, b) => a - b);
const texts = (received: { plaintext: Uint8Array | null }[]) => received.map((m) => (m.plaintext ? str(m.plaintext) : null));

/** Alice's device makes the server's group and adds Bob's. */
async function aliceAndBob() {
  const alice = await tab("alice");
  const bob = await tab("bob");
  const { groupId } = await alice.createGroup(SERVER);
  await alice.addDevices(groupId, id("bob"));
  await bob.joinWelcomesNow();
  return { alice, bob, groupId };
}

describe("what every device has passed goes, after 30 days", () => {
  it("is 30 days", () => expect(CIPHERTEXT_FLOOR_DAYS).toBe(30));

  it("keeps the messages a device has not fetched, deletes them once it has, and the group carries on", async () => {
    const { alice, bob, groupId } = await aliceAndBob();
    await alice.send(groupId, bytes("one"));
    await alice.send(groupId, bytes("two"));
    // Alice's device goes past her own; Bob's has fetched nothing yet
    await alice.receive(groupId);
    await pruneEncrypted(later());
    expect(seqs(groupId)).toEqual([1, 2]);

    expect(texts(await bob.receive(groupId))).toEqual(["one", "two"]);
    await pruneEncrypted(later());
    expect(seqs(groupId)).toEqual([]);
    expect(epochs(groupId)).toEqual([]);

    await alice.send(groupId, bytes("three"));
    expect(texts(await bob.receive(groupId))).toContain("three");
  });

  it("deletes nothing younger than the floor, however far the devices are", async () => {
    const { alice, bob, groupId } = await aliceAndBob();
    await alice.send(groupId, bytes("one"));
    await alice.receive(groupId);
    await bob.receive(groupId);
    await pruneEncrypted(new Date(Date.now() + (CIPHERTEXT_FLOOR_DAYS - 1) * DAY));
    expect(seqs(groupId)).toEqual([1]);
    expect(epochs(groupId)).toEqual([0]);
  });

  it("goes only as far as the device that is furthest behind, commits included", async () => {
    const { alice, bob, groupId } = await aliceAndBob();
    await alice.send(groupId, bytes("one"));
    await bob.receive(groupId);
    // the group moves twice while Bob's device is away
    await alice.commit(groupId);
    await alice.send(groupId, bytes("two"));
    await alice.commit(groupId);
    await alice.send(groupId, bytes("three"));
    await alice.receive(groupId);

    await pruneEncrypted(later());
    expect(seqs(groupId)).toEqual([2, 3]);
    expect(epochs(groupId)).toEqual([1, 2]);

    // what was kept is what it needs to catch up
    expect(texts(await bob.receive(groupId))).toEqual(["one", "two", "three"]);
    await pruneEncrypted(later());
    expect(seqs(groupId)).toEqual([]);
    expect(epochs(groupId)).toEqual([]);
  });

  it("does not wait for a device to fetch what was written before it joined", async () => {
    const { alice, bob, groupId } = await aliceAndBob();
    await alice.send(groupId, bytes("before carol"));
    await alice.receive(groupId);
    await bob.receive(groupId);
    await tab("carol");
    await alice.addDevices(groupId, id("carol"));
    // Carol's device has not opened the group: it holds back the commit that came after it joined, and nothing before
    await alice.commit(groupId);
    await alice.receive(groupId);
    await bob.receive(groupId);
    await pruneEncrypted(later());
    expect(seqs(groupId)).toEqual([]);
    expect(epochs(groupId)).toEqual([2]);

    const carol = await tab("carol");
    await carol.joinWelcomesNow();
    await alice.send(groupId, bytes("after carol"));
    expect(texts(await carol.receive(groupId))).toEqual(["after carol"]);
  });

  it("does not wait for a device that is out: revoked, or of a person the server has cut off", async () => {
    const { alice, groupId } = await aliceAndBob();
    await alice.send(groupId, bytes("one"));
    await alice.receive(groupId);
    await pruneEncrypted(later());
    expect(seqs(groupId)).toEqual([1]);
    // Bob is removed from the server; his device is still in the tree until a commit takes it out
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== id("bob"));
    await pruneEncrypted(later());
    expect(seqs(groupId)).toEqual([]);
  });

  it("deletes what is past the floor in a group with no device left to read it", async () => {
    const { alice, groupId } = await aliceAndBob();
    await alice.send(groupId, bytes("one"));
    db.current.tables.e2eeGroupMember.rows = [];
    await pruneEncrypted(later());
    expect(seqs(groupId)).toEqual([]);
    expect(epochs(groupId)).toEqual([]);
  });

  it("still receives when the server does not take the cursor, and says it again at the next catch-up", async () => {
    let answers = 500;
    let reports = 0;
    tabs.bob = (async () => {
      const lying = routeFetch("bob", (path) => {
        if (!path.endsWith("/cursor")) return;
        reports++;
        return { status: answers, data: {} };
      });
      const engine = await openTab((browsers.bob = newBrowser()), lying, { profile: "bob" });
      await provision(engine);
      return engine;
    })();
    const { alice, bob, groupId } = await aliceAndBob();
    await alice.send(groupId, bytes("one"));
    expect(texts(await bob.receive(groupId))).toEqual(["one"]);
    expect(reports).toBe(1);
    // nothing new in the group: the report that failed is made again, and one that went through is not
    answers = 200;
    await bob.receive(groupId);
    await bob.receive(groupId);
    expect(reports).toBe(2);
  });
});

describe("PUT /api/e2ee/groups/[groupId]/cursor", () => {
  const put = (who: Who, groupId: string, body: unknown) =>
    call(cursorRoute.PUT, who, { method: "PUT", url: `http://localhost/x`, params: { groupId }, headers: { origin: "http://localhost" }, body });
  const row = (groupId: string, userId: string) => db.current.tables.e2eeGroupMember.rows.find((m) => m.groupId === groupId && m.userId === userId)!;

  async function set() {
    const groupId = randomUUID();
    const t = db.current.tables;
    t.e2eeGroup.rows.push({ id: groupId, serverId: SERVER, channelId: null, closedAt: null, epoch: BigInt(3), nextSeq: BigInt(10), createdAt: new Date() });
    const devices = { alice: randomUUID(), bob: randomUUID() };
    for (const who of ["alice", "bob"] as const) {
      t.e2eeDevice.rows.push({ id: devices[who], userId: id(who), revokedAt: null });
      t.e2eeGroupMember.rows.push({ groupId, deviceId: devices[who], userId: id(who), addedEpoch: BigInt(0), cursorSeq: BigInt(0), cursorEpoch: BigInt(0) });
    }
    return { groupId, devices };
  }

  it("moves one's own device's cursor forward only, and never past where the group is", async () => {
    const { groupId, devices } = await set();
    expect((await put("alice", groupId, { deviceId: devices.alice, seq: 4, epoch: 2 })).status).toBe(200);
    expect(row(groupId, id("alice"))).toMatchObject({ cursorSeq: BigInt(4), cursorEpoch: BigInt(2) });
    expect((await put("alice", groupId, { deviceId: devices.alice, seq: 1, epoch: 1 })).status).toBe(200);
    expect(row(groupId, id("alice"))).toMatchObject({ cursorSeq: BigInt(4), cursorEpoch: BigInt(2) });
    expect((await put("alice", groupId, { deviceId: devices.alice, seq: 999, epoch: 999 })).status).toBe(200);
    expect(row(groupId, id("alice"))).toMatchObject({ cursorSeq: BigInt(10), cursorEpoch: BigInt(3) });
    expect(row(groupId, id("bob"))).toMatchObject({ cursorSeq: BigInt(0), cursorEpoch: BigInt(0) });
  });

  it("is refused for another person's device, and for someone who is not in the group", async () => {
    const { groupId, devices } = await set();
    expect((await put("alice", groupId, { deviceId: devices.bob, seq: 4, epoch: 1 })).status).toBe(403);
    expect((await put("carol", groupId, { deviceId: devices.alice, seq: 4, epoch: 1 })).status).toBe(404);
    expect((await put("alice", groupId, { deviceId: devices.alice, seq: -1, epoch: 1 })).status).toBe(400);
    expect(row(groupId, id("bob"))).toMatchObject({ cursorSeq: BigInt(0) });
  });
});

describe("the job", () => {
  it("runs at start and once a day, and the server starts it", async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(db.current.prisma.e2eeMessage, "groupBy");
    startEncryptedPrune();
    startEncryptedPrune();
    await vi.advanceTimersByTimeAsync(0);
    expect(spy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(readFileSync("src/instrumentation.ts", "utf8")).toContain("startEncryptedPrune()");
  });
});
