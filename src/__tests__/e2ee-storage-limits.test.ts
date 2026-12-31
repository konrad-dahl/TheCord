// @vitest-environment node
// What keeps the encrypted store from filling the disk (src/lib/e2ee-server/storage.ts), on the real engine and the real /api/e2ee routes: a
// person's day, the ceiling of the database and the floor of the disk. A refusal leaves the group in its epoch and the device able to read, and
// somebody can always be taken out. The size of the database and the free space are made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, makeKeyPackage, noise, people, session, type Who } from "./e2ee-helpers";
import { bytes, letIn, newBrowser, openTab, provision, str } from "./e2ee-browser-fakes";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));
const disk = vi.hoisted(() => ({ free: Number.MAX_SAFE_INTEGER as number }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));
vi.mock("@/lib/uploads", () => ({ freeUploadBytes: async () => disk.free }));

import { routeFetch } from "./e2ee-route-fetch";
import type { Fetch } from "@/lib/e2ee/api";
import * as commits from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as messages from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as blobs from "@/app/api/e2ee/groups/[groupId]/blobs/route";
import * as keyLog from "@/app/api/e2ee/key-log/route";
import * as keyPackages from "@/app/api/e2ee/devices/[deviceId]/key-packages/route";
import { MIN_FREE_DISK_BYTES } from "@/lib/attachments";
import { DATABASE_SIZE_TTL_MS, KEY_LOG_DAY_RATE, MAX_DATABASE_BYTES, REMOVAL_BYTES_PER_DAY, STORED_BYTES_PER_DAY } from "@/lib/e2ee-server/limits";
import { chargeStorage, resetStorageRoom, storageRoom } from "@/lib/e2ee-server/storage";
import { Refused } from "@/lib/e2ee-server/access";
import { STORAGE_BUDGET_REACHED, STORAGE_FULL } from "@/lib/storage-words";
import { resetLimits } from "@/lib/limits";

const SERVER = "s1";
const HOUR = 60 * 60_000;
const id = (who: Who) => people[who].id;
const tables = () => db.current.tables;

beforeEach(() => {
  db.current = createFakeE2eeDb();
  disk.free = Number.MAX_SAFE_INTEGER;
  resetStorageRoom();
  vi.stubEnv("E2EE_ENABLED", "true");
  tables().member.rows.push(
    { id: "m1", userId: id("alice"), serverId: SERVER, role: "OWNER" },
    { id: "m2", userId: id("bob"), serverId: SERVER, role: "GUEST" },
    { id: "m3", userId: id("carol"), serverId: SERVER, role: "GUEST" },
    { id: "m4", userId: id("dave"), serverId: SERVER, role: "GUEST" },
  );
});
afterEach(() => vi.unstubAllEnvs());

/** A person with one certified device. While `net.down`, its commits do not reach the server. */
async function person(who: Who) {
  const net = { down: false };
  const real = routeFetch(who);
  const fetchFn: Fetch = async (input, init) => {
    if (net.down && init?.method === "POST" && /\/commits$/.test(new URL(input, "http://localhost").pathname)) throw new TypeError("no network");
    return real(input, init);
  };
  const engine = await openTab(newBrowser(), fetchFn, { profile: who });
  const { deviceId } = await provision(engine);
  return { engine, deviceId, net };
}
type Person = Awaited<ReturnType<typeof person>>;

/** Alice's server group with Bob in it. */
async function group() {
  const alice = await person("alice");
  const bob = await person("bob");
  const { groupId } = await alice.engine.createGroup(SERVER);
  await letIn(alice.engine, groupId, id("bob"));
  await bob.engine.joinWelcomesNow();
  return { alice, bob, groupId };
}
const epochOf = (groupId: string) => Number(tables().e2eeGroup.rows.find((g) => g.id === groupId)!.epoch);
const roster = (groupId: string) => tables().e2eeGroupMember.rows.filter((m) => m.groupId === groupId).map((m) => m.userId);
const leaves = (who: Who) => void (tables().member.rows = tables().member.rows.filter((m) => m.userId !== id(who)));
const texts = async (who: Person, groupId: string) => (await who.engine.receive(groupId)).map((m) => (m.plaintext ? str(m.plaintext) : null));

/** The person has stored this much in the present hour. */
function used(who: Who, count: number, bucket = "e2ee-bytes") {
  const hour = Math.floor(Date.now() / HOUR);
  const row = { userId: id(who), bucket: `${bucket}:${hour % 24}`, windowStart: BigInt(hour * HOUR), count };
  tables().rateCounter.rows = [...tables().rateCounter.rows.filter((r) => r.userId !== row.userId || r.bucket !== row.bucket), row];
}
/** The size the database says it has, forgetting the one read before. */
function databaseIs(size: number) {
  db.current.size.bytes = size;
  resetStorageRoom();
}

describe("a person's day", () => {
  const count = (who: Who, n: number, now: number, kind?: "stored" | "removal") => db.current.prisma.$transaction((tx) => chargeStorage(tx as never, id(who), n, kind, now));

  it("counts what is stored over the last 24 hours, hour by hour, and each person and kind alone", async () => {
    const start = 500_000 * HOUR;
    await count("alice", STORED_BYTES_PER_DAY - 10, start);
    await count("alice", 10, start + 5 * HOUR);
    const over = await count("alice", 1, start + 6 * HOUR).catch((e: unknown) => e);
    expect(over).toBeInstanceOf(Refused);
    const { response } = over as Refused;
    expect(response.status).toBe(429);
    // The hour that holds the most goes out of the day 24 hours after it began
    expect(response.headers.get("Retry-After")).toBe(String((18 * HOUR) / 1000));
    expect(await response.json()).toEqual({ error: STORAGE_BUDGET_REACHED, code: "storage_budget", retryAfter: (18 * HOUR) / 1000 });
    // Refused and rolled back: it is not counted
    expect(tables().rateCounter.rows.reduce((n, r) => n + r.count, 0)).toBe(STORED_BYTES_PER_DAY);

    await count("bob", 1000, start + 6 * HOUR);
    await count("alice", REMOVAL_BYTES_PER_DAY, start + 6 * HOUR, "removal");
    await expect(count("alice", 1, start + 6 * HOUR, "removal")).rejects.toBeInstanceOf(Refused);
    await expect(count("alice", 1, start + 23 * HOUR)).rejects.toBeInstanceOf(Refused);
    await count("alice", STORED_BYTES_PER_DAY - 10, start + 24 * HOUR);
    await expect(count("alice", 1, start + 24 * HOUR)).rejects.toBeInstanceOf(Refused);
  });

  it("counts a message, a commit with its welcome once for each device, and key packages, by their real sizes", async () => {
    const { alice, groupId } = await group();
    const [carol, dave] = [await person("carol"), await person("dave")];
    const counted = () => tables().rateCounter.rows.filter((r) => r.userId === id("alice") && r.bucket.startsWith("e2ee-bytes:")).reduce((n, r) => n + r.count, 0);
    let before = counted();
    await alice.engine.send(groupId, bytes("hello"));
    const sent = tables().e2eeMessage.rows[tables().e2eeMessage.rows.length - 1];
    expect(counted() - before).toBe(sent.ciphertext.length);

    before = counted();
    const answer = await call(commits.POST, "alice", {
      method: "POST",
      params: { groupId },
      body: { deviceId: alice.deviceId, epoch: epochOf(groupId), commit: b64(noise(1000)), welcome: b64(noise(300)), adds: [carol, dave].map((p) => ({ deviceId: p.deviceId })) },
    });
    expect(answer.status).toBe(201);
    expect(counted() - before).toBe(1000 + 2 * 300);

    before = counted();
    const packs = await call(keyPackages.POST, "alice", { method: "POST", params: { deviceId: alice.deviceId }, body: { keyPackages: [makeKeyPackage(), makeKeyPackage()] } });
    expect(packs.status).toBe(201);
    expect(counted() - before).toBe(2 * 900);
  });

  it("refuses a commit that adds with nothing moved: the epoch, the list and the device stay as they were, and it goes through later", async () => {
    const { alice, bob, groupId } = await group();
    await person("carol");
    const [epoch, before] = [epochOf(groupId), tables().e2eeCommit.rows.length];
    used("alice", STORED_BYTES_PER_DAY);
    await expect(letIn(alice.engine, groupId, id("carol"))).rejects.toMatchObject({ status: 429, body: { code: "storage_budget" } });
    expect(epochOf(groupId)).toBe(epoch);
    expect(tables().e2eeCommit.rows).toHaveLength(before);
    expect(roster(groupId)).not.toContain(id("carol"));

    // Others go on, and she reads them
    await bob.engine.send(groupId, bytes("still here"));
    expect(await texts(alice, groupId)).toContain("still here");
    used("alice", 0);
    await letIn(alice.engine, groupId, id("carol"));
    expect(roster(groupId)).toContain(id("carol"));
  });

  it("says the server's words for a message, leaves no copy behind, and answers one stored before as it did", async () => {
    const { alice, bob, groupId } = await group();
    await alice.engine.send(groupId, bytes("first"));
    const stored = tables().e2eeMessage.rows[tables().e2eeMessage.rows.length - 1];
    used("alice", STORED_BYTES_PER_DAY);
    await expect(alice.engine.send(groupId, bytes("too much"))).rejects.toMatchObject({ name: "PostRefusedError", message: STORAGE_BUDGET_REACHED });

    const again = await call(messages.POST, "alice", { method: "POST", params: { groupId }, body: { deviceId: alice.deviceId, epoch: epochOf(groupId), clientId: stored.clientId, ciphertext: b64(noise(100)) } });
    expect(again.status).toBe(200);
    expect(again.data.id).toBe(stored.id);

    used("alice", 0);
    await alice.engine.send(groupId, bytes("the retry"));
    const read = await texts(bob, groupId);
    expect(read).not.toContain("too much");
    expect(read.filter((t) => t === "the retry")).toHaveLength(1);
  });

  it("does not stop a removal, which has a count of its own", async () => {
    const { alice, bob, groupId } = await group();
    used("alice", STORED_BYTES_PER_DAY);
    leaves("bob");
    expect((await alice.engine.applyRemovals(groupId)).removed).toEqual([bob.deviceId]);
    expect(roster(groupId)).toEqual([id("alice")]);

    used("alice", REMOVAL_BYTES_PER_DAY, "e2ee-removal-bytes");
    const epoch = epochOf(groupId);
    await expect(alice.engine.commit(groupId)).rejects.toMatchObject({ body: { code: "storage_budget" } });
    expect(epochOf(groupId)).toBe(epoch);
  });
});

describe("a database at its ceiling, or a disk that is nearly full", () => {
  for (const [what, fill] of [
    ["the database", () => databaseIs(MAX_DATABASE_BYTES)],
    ["the disk", () => void (disk.free = MIN_FREE_DISK_BYTES - 1)],
  ] as const) {
    it(`refuses messages, blobs and commits that add, and still takes somebody out: ${what}`, async () => {
      const { alice, bob, groupId } = await group();
      await person("carol");
      const epoch = epochOf(groupId);
      fill();
      await expect(alice.engine.send(groupId, bytes("no"))).rejects.toMatchObject({ name: "PostRefusedError", message: STORAGE_FULL });
      await expect(letIn(alice.engine, groupId, id("carol"))).rejects.toMatchObject({ status: 507, body: { code: "storage_full" } });
      const blob = await call(blobs.POST, "alice", { method: "POST", url: `http://localhost/api/e2ee/groups/${groupId}/blobs?deviceId=${alice.deviceId}`, params: { groupId }, raw: noise(100) });
      expect([blob.status, blob.data.code]).toEqual([507, "storage_full"]);
      expect(epochOf(groupId)).toBe(epoch);
      expect(tables().e2eeBlob.rows).toHaveLength(0);

      // Reading goes on, and so does taking somebody out
      expect(await texts(bob, groupId)).not.toContain("no");
      leaves("bob");
      expect((await alice.engine.applyRemovals(groupId)).removed).toEqual([bob.deviceId]);
      expect(epochOf(groupId)).toBe(epoch + 1);
    });
  }

  it("opens a server and takes out who was removed, while the people who ask to come in wait for room", async () => {
    const alice = await person("alice");
    await person("bob");
    const groupId = (await alice.engine.channels.open(SERVER)).groupId!;
    await letIn(alice.engine, groupId, id("bob"));
    const carol = await person("carol");
    await alice.engine.approvePerson(groupId, id("carol"), (await carol.engine.ownIdentity()).key);
    await carol.engine.requestJoin(groupId);
    databaseIs(MAX_DATABASE_BYTES);
    leaves("bob");
    expect(await alice.engine.channels.open(SERVER, { members: [id("alice"), id("carol")] })).toMatchObject({ joined: true });
    expect(roster(groupId)).toEqual([id("alice")]);
    expect((await alice.engine.admitPending(groupId)).added).toEqual([]);

    databaseIs(0);
    expect((await alice.engine.admitPending(groupId)).added).toEqual([carol.deviceId]);
  });

  it("lets go of a commit that was cut off on its way when there is no room for it, so the group can be read", async () => {
    const { alice, bob, groupId } = await group();
    await person("carol");
    // The request never arrives: the device keeps the commit, and says it again at the next read
    alice.net.down = true;
    await expect(letIn(alice.engine, groupId, id("carol"))).rejects.toThrow("no network");
    alice.net.down = false;
    await bob.engine.send(groupId, bytes("meanwhile"));
    databaseIs(MAX_DATABASE_BYTES);
    expect(await texts(alice, groupId)).toContain("meanwhile");
    databaseIs(0);
    await letIn(alice.engine, groupId, id("carol"));
    expect(roster(groupId)).toContain(id("carol"));
  });

  it("asks for the size of the database once a minute, and lets the write go on when it cannot be read", async () => {
    const asked = vi.spyOn(db.current.prisma, "$queryRaw");
    const now = Date.now();
    expect(await storageRoom(now)).toBeNull();
    db.current.size.bytes = MAX_DATABASE_BYTES;
    expect(await storageRoom(now + DATABASE_SIZE_TTL_MS - 1)).toBeNull();
    expect(asked).toHaveBeenCalledTimes(1);
    expect((await storageRoom(now + DATABASE_SIZE_TTL_MS))?.status).toBe(507);
    db.current.size.bytes = MAX_DATABASE_BYTES - 1;
    disk.free = MIN_FREE_DISK_BYTES;
    expect(await storageRoom(now + 2 * DATABASE_SIZE_TTL_MS)).toBeNull();

    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    asked.mockRejectedValue(new Error("no answer"));
    expect(await storageRoom(now + 3 * DATABASE_SIZE_TTL_MS)).toBeNull();
    said.mockRestore();
  });
});

describe("the key log", () => {
  it("takes so many entries a day from one person and no more", async () => {
    let head = b64(Buffer.alloc(32));
    const add = async () => {
      resetLimits();
      return call(keyLog.POST, "alice", { method: "POST", body: { prevHash: head, entry: b64(noise(40)) } });
    };
    for (let i = 0; i < KEY_LOG_DAY_RATE.max; i++) {
      const r = await add();
      expect(r.status).toBe(201);
      head = r.data.hash;
    }
    expect((await add()).status).toBe(429);
    expect(tables().e2eeKeyLogEntry.rows).toHaveLength(KEY_LOG_DAY_RATE.max);
  });
});
