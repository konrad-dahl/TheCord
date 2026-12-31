// @vitest-environment node
// The contract of the end-to-end encryption routes under /api/e2ee, run on the real routes with an in-memory database that keeps
// the real schema's unique keys and rolls transactions back. Only the session is faked (the second-factor gate and the
// terms are tested for every route by second-factor-gate.test.ts and e2ee-gate.test.ts).
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, makeDevice, makeKeyPackage, noise, people, session, type Who } from "./e2ee-helpers";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

import * as devices from "@/app/api/e2ee/devices/route";
import * as device from "@/app/api/e2ee/devices/[deviceId]/route";
import * as keyPackages from "@/app/api/e2ee/devices/[deviceId]/key-packages/route";
import * as claim from "@/app/api/e2ee/users/[userId]/key-packages/claim/route";
import * as userDevices from "@/app/api/e2ee/users/[userId]/devices/route";
import * as userKeyLog from "@/app/api/e2ee/users/[userId]/key-log/route";
import * as keyLog from "@/app/api/e2ee/key-log/route";
import * as groups from "@/app/api/e2ee/groups/route";
import * as group from "@/app/api/e2ee/groups/[groupId]/route";
import * as commits from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as messages from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as pending from "@/app/api/e2ee/groups/[groupId]/pending-joins/route";
import * as pendingOne from "@/app/api/e2ee/groups/[groupId]/pending-joins/[deviceId]/route";
import * as groupBlobs from "@/app/api/e2ee/groups/[groupId]/blobs/route";
import * as blob from "@/app/api/e2ee/blobs/[id]/route";
import * as welcomes from "@/app/api/e2ee/welcomes/route";
import * as welcomeOne from "@/app/api/e2ee/welcomes/[id]/route";
import {
  BLOB_MAX_BYTES,
  BLOB_QUOTA_COUNT,
  CERTIFICATE_MAX_BYTES,
  COMMIT_MAX_BYTES,
  COMMIT_PAGE_BYTES,
  KEY_LOG_START,
  KEY_PACKAGE_MAX_BYTES,
  MAX_ADDS_PER_COMMIT,
  MAX_LIVE_DEVICES,
  MAX_UNCLAIMED_KEY_PACKAGES,
  MESSAGE_MAX_BYTES,
  WELCOME_MAX_BYTES,
} from "@/lib/e2ee-server/limits";
import { groupFor } from "@/lib/e2ee-server/access";
import { MESSAGE_RATE, resetLimits } from "@/lib/limits";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { createHash } from "node:crypto";

type Device = ReturnType<typeof makeDevice>;
const BASE = "http://localhost/api/e2ee";

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  const members = db.current.tables.member;
  members.rows.push(
    { id: "m1", userId: people.alice.id, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: "s1", role: "GUEST" },
    { id: "m3", userId: people.carol.id, serverId: "s1", role: "GUEST" },
    { id: "m4", userId: people.dave.id, serverId: "s2", role: "OWNER" },
  );
});
afterEach(() => vi.unstubAllEnvs());

async function register(who: Who, d: Device = makeDevice()): Promise<Device> {
  const r = await call(devices.POST, who, { method: "POST", url: `${BASE}/devices`, body: d });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return d;
}
async function publish(who: Who, d: Device, count = 3, lastResort = false) {
  const keyPackagesToSend = Array.from({ length: count }, () => makeKeyPackage());
  if (lastResort) keyPackagesToSend.push(makeKeyPackage({ lastResort: true }));
  return call(keyPackages.POST, who, { method: "POST", url: `${BASE}/devices/${d.deviceId}/key-packages`, params: { deviceId: d.deviceId }, body: { keyPackages: keyPackagesToSend } });
}
async function makeGroup(who: Who, d: Device, serverId: string | null = "s1") {
  const r = await call(groups.POST, who, { method: "POST", url: `${BASE}/groups`, body: { deviceId: d.deviceId, serverId } });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.groupId as string;
}
const claimFor = (who: Who, target: Who, body: unknown = {}) =>
  call(claim.POST, who, { method: "POST", url: `${BASE}/users/${people[target].id}/key-packages/claim`, params: { userId: people[target].id }, body });
const commitTo = (who: Who, groupId: string, body: Record<string, unknown>) =>
  call(commits.POST, who, { method: "POST", url: `${BASE}/groups/${groupId}/commits`, params: { groupId }, body });
const send = (who: Who, groupId: string, body: Record<string, unknown>) =>
  call(messages.POST, who, { method: "POST", url: `${BASE}/groups/${groupId}/messages`, params: { groupId }, body });
const addDevice = (who: Who, from: Device, groupId: string, epoch: number, to: Device) =>
  commitTo(who, groupId, { deviceId: from.deviceId, epoch, commit: b64(noise(400)), welcome: b64(noise(600)), adds: [{ deviceId: to.deviceId }], removes: [] });

/** Alice and Bob each with a device and key packages, Alice's group in epoch 1 with both in it. */
async function pair() {
  const a = await register("alice");
  const b = await register("bob");
  await publish("bob", b);
  const groupId = await makeGroup("alice", a);
  const added = await addDevice("alice", a, groupId, 0, b);
  expect(added.status, JSON.stringify(added.data)).toBe(201);
  return { a, b, groupId };
}

describe("the flag", () => {
  it("keeps every route at 404 while E2EE_ENABLED is not true, and touches no data", async () => {
    vi.stubEnv("E2EE_ENABLED", "");
    const spy = vi.spyOn(db.current.prisma.e2eeDevice, "create");
    const r = await call(devices.POST, "alice", { method: "POST", url: `${BASE}/devices`, body: makeDevice() });
    expect(r).toMatchObject({ status: 404, data: { error: "Not found" } });
    expect((await call(devices.GET, "alice", { url: `${BASE}/devices` })).status).toBe(404);
    expect((await call(groups.GET, "alice", { url: `${BASE}/groups?deviceId=${randomUUID()}` })).status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
    expect(db.current.dump()).toBe("");
  });

  it("answers a visitor with no session 401, flag or no flag", async () => {
    expect((await call(devices.GET, undefined, { url: `${BASE}/devices` })).status).toBe(401);
  });
});

describe("devices and certificates", () => {
  it("registers a device and lists it back with its certificate", async () => {
    const d = await register("alice");
    const list = await call(devices.GET, "alice", { url: `${BASE}/devices` });
    expect(list.data.devices).toEqual([expect.objectContaining({ deviceId: d.deviceId, certificate: d.certificate, revokedAt: null })]);
    expect((await call(devices.GET, "bob", { url: `${BASE}/devices` })).data.devices).toEqual([]);
  });

  it("refuses a device id that is taken, by anyone", async () => {
    const d = await register("alice");
    expect((await call(devices.POST, "alice", { method: "POST", url: `${BASE}/devices`, body: d })).status).toBe(409);
    expect((await call(devices.POST, "bob", { method: "POST", url: `${BASE}/devices`, body: d })).status).toBe(409);
  });

  it("refuses a malformed body: an id that is not a UUID, bytes that are not base64url, an empty or oversize certificate, extra fields", async () => {
    const post = (body: unknown) => call(devices.POST, "alice", { method: "POST", url: `${BASE}/devices`, body });
    const ok = makeDevice();
    expect((await post({ ...ok, deviceId: "not-an-id" })).status).toBe(400);
    expect((await post({ ...ok, certificate: "abc+/=" })).status).toBe(400);
    expect((await post({ ...ok, certificate: "" })).status).toBe(400);
    expect((await post({ ...ok, certificate: b64(noise(CERTIFICATE_MAX_BYTES + 1)) })).status).toBe(400);
    expect((await post({ ...ok, name: "Anna's phone" })).status).toBe(400);
    expect((await post("{nope")).status).toBe(400);
    expect((await post({ ...ok, certificate: b64(noise(CERTIFICATE_MAX_BYTES)) })).status).toBe(201);
  });

  it("holds a person to MAX_LIVE_DEVICES live devices, and a revoked one does not count", async () => {
    const made: Device[] = [];
    for (let i = 0; i < MAX_LIVE_DEVICES; i++) made.push(await register("alice"));
    expect((await call(devices.POST, "alice", { method: "POST", url: `${BASE}/devices`, body: makeDevice() })).status).toBe(409);
    expect((await call(device.DELETE, "alice", { method: "DELETE", url: `${BASE}/devices/${made[0].deviceId}`, params: { deviceId: made[0].deviceId } })).status).toBe(200);
    resetLimits(); // the day's registrations are used up too, which is a rule of its own
    expect((await call(devices.POST, "alice", { method: "POST", url: `${BASE}/devices`, body: makeDevice() })).status).toBe(201);
  });

  it("shows a device to a person who shares a server, and to nobody else", async () => {
    const a = await register("alice");
    const read = (who: Who) => call(userDevices.GET, who, { url: `${BASE}/users/${people.alice.id}/devices`, params: { userId: people.alice.id } });
    expect((await read("bob")).data.devices).toEqual([{ deviceId: a.deviceId, certificate: a.certificate }]);
    expect((await read("alice")).status).toBe(200);
    expect((await read("dave")).status).toBe(404);
  });

  it("revokes a device: its key packages, welcomes, pending joins and place in a group are deleted, and it is refused afterwards", async () => {
    const { a, b, groupId } = await pair();
    expect(db.current.tables.e2eeWelcome.rows).toHaveLength(1);
    expect((await call(device.DELETE, "alice", { method: "DELETE", url: `${BASE}/devices/${b.deviceId}`, params: { deviceId: b.deviceId } })).status).toBe(404); // not hers
    expect((await call(device.DELETE, "bob", { method: "DELETE", url: `${BASE}/devices/${b.deviceId}`, params: { deviceId: b.deviceId } })).status).toBe(200);
    for (const t of ["e2eeKeyPackage", "e2eeWelcome", "e2eePendingJoin"] as const) expect(db.current.tables[t].rows).toHaveLength(0);
    expect(db.current.tables.e2eeGroupMember.rows.map((r) => r.deviceId)).toEqual([a.deviceId]);
    expect(db.current.tables.e2eeDevice.rows.find((r) => r.id === b.deviceId)?.revokedAt).toBeInstanceOf(Date);
    // refused everywhere, and revoking twice is 404
    expect((await call(device.DELETE, "bob", { method: "DELETE", url: `${BASE}/devices/${b.deviceId}`, params: { deviceId: b.deviceId } })).status).toBe(404);
    expect((await send("bob", groupId, { deviceId: b.deviceId, epoch: 1, clientId: randomUUID(), ciphertext: b64(noise(50)) })).status).toBe(404);
    expect((await publish("bob", b)).status).toBe(404);
    expect((await claimFor("alice", "bob")).data.devices).toEqual([]);
  });
});

describe("key packages", () => {
  it("stores them, counts them for the device and hands each out once", async () => {
    const b = await register("bob");
    expect((await publish("bob", b, 3)).status).toBe(201);
    const count = await call(keyPackages.GET, "bob", { url: `${BASE}/devices/${b.deviceId}/key-packages`, params: { deviceId: b.deviceId } });
    expect(count.data).toEqual({ available: 3, lastResort: false });
    const first = await claimFor("alice", "bob");
    expect(first.status).toBe(200);
    expect(first.data.devices).toHaveLength(1);
    expect(first.data.devices[0]).toMatchObject({ deviceId: b.deviceId, certificate: b.certificate, lastResort: false });
    const seen = new Set([first.data.devices[0].ref]);
    for (let i = 0; i < 2; i++) seen.add((await claimFor("carol", "bob")).data.devices[0].ref);
    expect(seen.size).toBe(3);
    const empty = await claimFor("alice", "bob");
    expect(empty.data).toEqual({ devices: [], missing: [b.deviceId] });
  });

  it("gives two claims at the same moment two different packages", async () => {
    const b = await register("bob");
    await publish("bob", b, 2);
    const both = await Promise.all([claimFor("alice", "bob"), claimFor("carol", "bob")]);
    const refs = both.map((r) => r.data.devices[0]?.ref);
    expect(refs.every(Boolean)).toBe(true);
    expect(new Set(refs).size).toBe(2);
  });

  it("falls back to the last resort package, which is never used up, and replaces it when a new one comes", async () => {
    const b = await register("bob");
    await publish("bob", b, 1, true);
    const taken = await claimFor("alice", "bob");
    expect(taken.data.devices[0].lastResort).toBe(false);
    const a1 = await claimFor("alice", "bob");
    const a2 = await claimFor("carol", "bob");
    expect(a1.data.devices[0]).toMatchObject({ lastResort: true });
    expect(a2.data.devices[0].ref).toBe(a1.data.devices[0].ref);
    expect((await call(keyPackages.GET, "bob", { url: `${BASE}/devices/${b.deviceId}/key-packages`, params: { deviceId: b.deviceId } })).data).toEqual({ available: 0, lastResort: true });
    await publish("bob", b, 0 + 1, true);
    expect(db.current.tables.e2eeKeyPackage.rows.filter((r) => r.lastResort)).toHaveLength(1);
    expect((await claimFor("alice", "bob")).data.devices[0].ref).not.toBe(a1.data.devices[0].ref);
  });

  it("does not hand out a package past its expiry", async () => {
    const b = await register("bob");
    await publish("bob", b, 1);
    for (const row of db.current.tables.e2eeKeyPackage.rows) row.expiresAt = new Date(Date.now() - 1000);
    expect((await claimFor("alice", "bob")).data.missing).toEqual([b.deviceId]);
  });

  it("claims only the devices asked for, and only for people who share a server", async () => {
    const b1 = await register("bob");
    const b2 = await register("bob");
    await publish("bob", b1);
    await publish("bob", b2);
    const one = await claimFor("alice", "bob", { deviceIds: [b2.deviceId] });
    expect(one.data.devices.map((d: { deviceId: string }) => d.deviceId)).toEqual([b2.deviceId]);
    expect((await claimFor("dave", "bob")).status).toBe(404);
    expect(db.current.tables.e2eeKeyPackage.rows.filter((r) => r.claimedAt).length).toBe(1);
  });

  it("refuses bad uploads: someone else's device, a past or distant expiry, a repeated ref, two last resorts, too many, oversize", async () => {
    const b = await register("bob");
    const post = (body: unknown, who: Who = "bob") => call(keyPackages.POST, who, { method: "POST", url: `${BASE}/devices/${b.deviceId}/key-packages`, params: { deviceId: b.deviceId }, body });
    expect((await post({ keyPackages: [makeKeyPackage()] }, "alice")).status).toBe(404);
    expect((await post({ keyPackages: [makeKeyPackage({ expiresInMs: -1000 })] })).status).toBe(400);
    expect((await post({ keyPackages: [makeKeyPackage({ expiresInMs: 91 * 24 * 60 * 60_000 })] })).status).toBe(400);
    const dup = makeKeyPackage();
    expect((await post({ keyPackages: [dup, { ...makeKeyPackage(), ref: dup.ref }] })).status).toBe(400);
    expect((await post({ keyPackages: [makeKeyPackage({ lastResort: true }), makeKeyPackage({ lastResort: true })] })).status).toBe(400);
    expect((await post({ keyPackages: [] })).status).toBe(400);
    expect((await post({ keyPackages: Array.from({ length: 51 }, () => makeKeyPackage()) })).status).toBe(400);
    expect((await post({ keyPackages: [{ ...makeKeyPackage(), keyPackage: b64(noise(KEY_PACKAGE_MAX_BYTES + 1)) }] })).status).toBe(400);
    expect((await post({ keyPackages: [{ ...makeKeyPackage(), ref: b64(noise(8)) }] })).status).toBe(400);
    expect((await post({ keyPackages: [makeKeyPackage()] })).status).toBe(201);
    expect((await post({ keyPackages: [{ ...makeKeyPackage(), ref: dup.ref }, { ...makeKeyPackage(), ref: dup.ref }] })).status).toBe(400);
    expect(db.current.tables.e2eeKeyPackage.rows).toHaveLength(1);
  });

  it("holds a device to MAX_UNCLAIMED_KEY_PACKAGES, and a refused upload stores nothing", async () => {
    const b = await register("bob");
    for (let i = 0; i < MAX_UNCLAIMED_KEY_PACKAGES / 50; i++) expect((await publish("bob", b, 50)).status).toBe(201);
    expect((await publish("bob", b, 1)).status).toBe(409);
    expect(db.current.tables.e2eeKeyPackage.rows).toHaveLength(MAX_UNCLAIMED_KEY_PACKAGES);
  });

  it("refuses a ref that is already stored, and keeps the whole upload out", async () => {
    const b = await register("bob");
    const c = await register("carol");
    const shared = makeKeyPackage();
    expect((await call(keyPackages.POST, "bob", { method: "POST", url: `${BASE}/x`, params: { deviceId: b.deviceId }, body: { keyPackages: [shared] } })).status).toBe(201);
    const again = await call(keyPackages.POST, "carol", { method: "POST", url: `${BASE}/x`, params: { deviceId: c.deviceId }, body: { keyPackages: [makeKeyPackage(), shared] } });
    expect(again.status).toBe(409);
    expect(db.current.tables.e2eeKeyPackage.rows).toHaveLength(1);
  });
});

describe("groups, commits and the epoch compare-and-swap", () => {
  it("makes a group in epoch 0 with the caller's device as its only member", async () => {
    const a = await register("alice");
    const groupId = await makeGroup("alice", a);
    const state = await call(group.GET, "alice", { url: `${BASE}/groups/${groupId}`, params: { groupId } });
    expect(state.data).toMatchObject({ groupId, serverId: "s1", epoch: 0, lastSeq: 0, devices: [{ deviceId: a.deviceId, userId: people.alice.id, addedEpoch: 0 }] });
    const list = await call(groups.GET, "alice", { url: `${BASE}/groups?deviceId=${a.deviceId}` });
    expect(list.data.groups).toEqual([{ groupId, serverId: "s1", channelId: null, epoch: 0 }]);
  });

  it("refuses a group for a server the person is not in, and for a device that is not theirs", async () => {
    const a = await register("alice");
    expect((await call(groups.POST, "alice", { method: "POST", url: `${BASE}/groups`, body: { deviceId: a.deviceId, serverId: "s2" } })).status).toBe(404);
    expect((await call(groups.POST, "bob", { method: "POST", url: `${BASE}/groups`, body: { deviceId: a.deviceId } })).status).toBe(404);
    expect((await call(groups.GET, "bob", { url: `${BASE}/groups?deviceId=${a.deviceId}` })).status).toBe(404);
    expect((await call(groups.GET, "alice", { url: `${BASE}/groups` })).status).toBe(400);
  });

  it("adds a device with a commit: the epoch moves, the welcome waits for the device, the list changes", async () => {
    const { a, b, groupId } = await pair();
    const state = await call(group.GET, "bob", { url: `${BASE}/groups/${groupId}`, params: { groupId } });
    expect(state.data.epoch).toBe(1);
    expect(state.data.devices.map((d: { deviceId: string }) => d.deviceId).sort()).toEqual([a.deviceId, b.deviceId].sort());
    const waiting = await call(welcomes.GET, "bob", { url: `${BASE}/welcomes?deviceId=${b.deviceId}` });
    expect(waiting.data.welcomes).toEqual([expect.objectContaining({ groupId, epoch: 1 })]);
    // the welcome is the device's alone
    expect((await call(welcomes.GET, "alice", { url: `${BASE}/welcomes?deviceId=${b.deviceId}` })).status).toBe(404);
    const id = waiting.data.welcomes[0].id;
    expect((await call(welcomeOne.DELETE, "alice", { method: "DELETE", url: `${BASE}/welcomes/${id}`, params: { id } })).status).toBe(404);
    expect((await call(welcomeOne.DELETE, "bob", { method: "DELETE", url: `${BASE}/welcomes/${id}`, params: { id } })).status).toBe(200);
    expect((await call(welcomes.GET, "bob", { url: `${BASE}/welcomes?deviceId=${b.deviceId}` })).data.welcomes).toEqual([]);
  });

  it("hands out a new welcome past any number of older ones for groups that were closed", async () => {
    const { b, groupId } = await pair();
    const { e2eeGroup, e2eeGroupMember, e2eeWelcome } = db.current.tables;
    for (let i = 0; i < 60; i++) {
      const stale = randomUUID();
      e2eeGroup.rows.push({ id: stale, serverId: "s1", channelId: null, closedAt: new Date(), closedChannelId: null, restartedAt: null });
      e2eeGroupMember.rows.push({ groupId: stale, deviceId: b.deviceId, userId: people.bob.id });
      e2eeWelcome.rows.push({ id: randomUUID(), groupId: stale, deviceId: b.deviceId, epoch: BigInt(1), welcome: Buffer.from("old"), createdAt: new Date("2026-01-01T00:00:00Z") });
    }
    const waiting = await call(welcomes.GET, "bob", { url: `${BASE}/welcomes?deviceId=${b.deviceId}` });
    expect(waiting.data.welcomes.map((w: { groupId: string }) => w.groupId)).toEqual([groupId]);
  });

  it("lets exactly one of two commits made in the same epoch through, whatever order they arrive in", async () => {
    const { a, b, groupId } = await pair();
    // Adding someone else's device is for the admins of the server (see the rules of the commit route): both who commit here are
    db.current.tables.member.rows.find((m) => m.userId === people.bob.id)!.role = "MODERATOR";
    const c = await register("carol");
    const d = await register("carol");
    const e = await register("bob");
    const results = await Promise.all([
      addDevice("alice", a, groupId, 1, c),
      addDevice("bob", b, groupId, 1, d),
      addDevice("alice", a, groupId, 1, e),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(loser.data).toMatchObject({ error: "The group has moved on", code: "epoch_stale", epoch: 2 });
    expect(loser.data.commits).toEqual([expect.objectContaining({ epoch: 1 })]);
    // one commit stored for epoch 1, the group in epoch 2, and only the winner's device was added
    expect(db.current.tables.e2eeCommit.rows.filter((r) => r.epoch === BigInt(1))).toHaveLength(1);
    expect((await call(group.GET, "alice", { url: `${BASE}/groups/${groupId}`, params: { groupId } })).data.epoch).toBe(2);
    expect(db.current.tables.e2eeGroupMember.rows).toHaveLength(3);
    expect(db.current.tables.e2eeWelcome.rows.filter((w) => w.epoch === BigInt(2))).toHaveLength(1);
  });

  it("refuses a commit made in an epoch the group has left, and stores nothing from it", async () => {
    const { a, groupId } = await pair();
    const c = await register("carol");
    await publish("carol", c);
    const stale = await addDevice("alice", a, groupId, 0, c);
    expect(stale).toMatchObject({ status: 409, data: { epoch: 1 } });
    expect(db.current.tables.e2eeGroupMember.rows).toHaveLength(2);
    expect(db.current.tables.e2eeCommit.rows).toHaveLength(1);
    const ahead = await addDevice("alice", a, groupId, 5, c);
    expect(ahead.status).toBe(409);
  });

  it("rolls the whole commit back when one add is refused: the epoch does not move", async () => {
    const { a, b, groupId } = await pair();
    const c = await register("carol");
    const second = await commitTo("alice", groupId, {
      deviceId: a.deviceId,
      epoch: 1,
      commit: b64(noise(100)),
      welcome: b64(noise(50)),
      adds: [{ deviceId: c.deviceId }, { deviceId: b.deviceId }], // b is in already
      removes: [],
    });
    expect(second.status).toBe(409);
    expect((await call(group.GET, "alice", { url: `${BASE}/groups/${groupId}`, params: { groupId } })).data.epoch).toBe(1);
    expect(db.current.tables.e2eeCommit.rows).toHaveLength(1);
    expect(db.current.tables.e2eeWelcome.rows.filter((w) => w.deviceId === c.deviceId)).toHaveLength(0);
  });

  it("tells the person and those who share a server with them that a key log changed, and nobody else", async () => {
    const heard: Record<string, DirectEvent[]> = { alice: [], bob: [], dave: [] };
    const stops = (["alice", "bob", "dave"] as const).map((who) => subscribeUser(people[who].id, (event) => heard[who].push(event)));
    const appended = await call(keyLog.POST, "alice", { method: "POST", url: `${BASE}/key-log`, body: { prevHash: b64(KEY_LOG_START), entry: b64(noise(200)) } });
    stops.forEach((stop) => stop());
    expect(appended.status, JSON.stringify(appended.data)).toBe(201);
    expect(heard.alice).toEqual([{ type: "e2ee.keys.changed", userId: people.alice.id }]);
    expect(heard.bob).toEqual(heard.alice);
    expect(heard.dave).toEqual([]);
  });

  it("tells the person, and nobody else, when a device of theirs can be added to groups: at its first key packages and not at a refill", async () => {
    const b = await register("bob");
    const heard: Record<string, DirectEvent[]> = { alice: [], bob: [] };
    const stops = (["alice", "bob"] as const).map((who) => subscribeUser(people[who].id, (event) => heard[who].push(event)));
    expect((await publish("bob", b, 2)).status).toBe(201);
    expect((await publish("bob", b, 2)).status).toBe(201);
    stops.forEach((stop) => stop());
    expect(heard.bob).toEqual([{ type: "e2ee.device.ready", deviceId: b.deviceId }]);
    expect(heard.alice).toEqual([]);
  });

  it("decides who may read a group with one query", async () => {
    const { groupId } = await pair();
    const real = db.current.prisma;
    const queries: string[] = [];
    const counted = (table: string, model: Record<string, unknown>) =>
      new Proxy(model, {
        get: (target, method: string) => (...args: unknown[]) => {
          queries.push(`${table}.${method}`);
          return (target[method] as (...a: unknown[]) => unknown)(...args);
        },
      });
    db.current.prisma = new Proxy(real, { get: (target, table: string) => counted(table, (target as unknown as Record<string, Record<string, unknown>>)[table]) });
    const asked = async (who: Who) => {
      queries.length = 0;
      const found = await groupFor(people[who].id, groupId);
      expect(queries).toEqual(["e2eeGroup.findFirst"]);
      return found?.id ?? null;
    };
    expect(await asked("bob")).toBe(groupId);
    expect(await asked("dave")).toBeNull();
    // A person who left the server is out at once, though their device is still in the tree
    real.member.rows = real.member.rows.filter((m) => m.userId !== people.bob.id);
    expect(await asked("bob")).toBeNull();
    db.current.prisma = real;
  });

  it("serves the commits in order from an epoch, so a device can catch up", async () => {
    const { a, groupId } = await pair();
    const c = await register("carol");
    expect((await addDevice("alice", a, groupId, 1, c)).status).toBe(201);
    const all = await call(commits.GET, "alice", { url: `${BASE}/groups/${groupId}/commits?after=0`, params: { groupId } });
    expect(all.data).toMatchObject({ epoch: 3 - 1, hasMore: false });
    expect(all.data.commits.map((x: { epoch: number }) => x.epoch)).toEqual([0, 1]);
    const tail = await call(commits.GET, "alice", { url: `${BASE}/groups/${groupId}/commits?after=1&limit=1`, params: { groupId } });
    expect(tail.data.commits.map((x: { epoch: number }) => x.epoch)).toEqual([1]);
    const first = await call(commits.GET, "alice", { url: `${BASE}/groups/${groupId}/commits?limit=1`, params: { groupId } });
    expect(first.data.hasMore).toBe(true);
    expect((await call(commits.GET, "alice", { url: `${BASE}/groups/${groupId}/commits?after=x`, params: { groupId } })).status).toBe(400);
  });

  it("cuts a page of commits by their bytes, in the list and in the answer for a passed epoch", async () => {
    const { a, groupId } = await pair();
    // Six commits of 400 KiB from epoch 1 on, and one at the end that is larger than a page by itself
    const stored = db.current.tables.e2eeCommit.rows;
    for (let epoch = 1; epoch <= 6; epoch++) stored.push({ groupId, epoch: BigInt(epoch), commit: noise(400 * 1024), createdAt: new Date() });
    stored.push({ groupId, epoch: BigInt(7), commit: noise(COMMIT_PAGE_BYTES + 1), createdAt: new Date() });
    db.current.tables.e2eeGroup.rows.find((g) => g.id === groupId)!.epoch = BigInt(8);

    const page = async (after: number) => {
      const { data } = await call(commits.GET, "alice", { url: `${BASE}/groups/${groupId}/commits?after=${after}`, params: { groupId } });
      return { epochs: data.commits.map((x: { epoch: number }) => x.epoch), hasMore: data.hasMore };
    };
    expect(await page(1)).toEqual({ epochs: [1, 2], hasMore: true });
    expect(await page(3)).toEqual({ epochs: [3, 4], hasMore: true });
    expect(await page(5)).toEqual({ epochs: [5, 6], hasMore: true });
    // A page always holds one, so a device gets past a commit of any size
    expect(await page(7)).toEqual({ epochs: [7], hasMore: false });

    const stale = await commitTo("alice", groupId, { deviceId: a.deviceId, epoch: 1, commit: b64(noise(100)), adds: [], removes: [] });
    expect(stale.status).toBe(409);
    expect(stale.data.commits.map((x: { epoch: number }) => x.epoch)).toEqual([1, 2]);
    expect(stale.data.hasMore).toBe(true);
  });

  it("adds only members of the group's server, and in a group with no server only the caller's own devices", async () => {
    const a = await register("alice");
    const stranger = await register("dave");
    const groupId = await makeGroup("alice", a);
    expect((await addDevice("alice", a, groupId, 0, stranger)).status).toBe(403);
    const loose = await makeGroup("alice", a, null);
    const mine = await register("alice");
    const bobs = await register("bob");
    expect((await addDevice("alice", a, loose, 0, bobs)).status).toBe(403);
    expect((await addDevice("alice", a, loose, 0, mine)).status).toBe(201);
    expect((await addDevice("alice", a, loose, 1, { ...makeDevice() })).status).toBe(400); // a device that does not exist
  });

  it("lets an owner remove anyone's device, and refuses a guest removing someone else's or their own", async () => {
    const { a, b, groupId } = await pair();
    const c = await register("carol");
    expect((await addDevice("alice", a, groupId, 1, c)).status).toBe(201);
    const remove = (who: Who, from: Device, epoch: number, ids: string[]) =>
      commitTo(who, groupId, { deviceId: from.deviceId, epoch, commit: b64(noise(100)), adds: [], removes: ids });
    expect((await remove("bob", b, 2, [c.deviceId])).status).toBe(403);
    expect((await remove("bob", b, 2, [randomUUID()])).status).toBe(400);
    expect((await remove("alice", a, 2, [c.deviceId])).status).toBe(201); // the owner
    expect((await remove("bob", b, 3, [b.deviceId])).status).toBe(403); // himself
    expect((await remove("alice", a, 3, [b.deviceId])).status).toBe(201);
    expect(db.current.tables.e2eeGroupMember.rows.map((r) => r.deviceId)).toEqual([a.deviceId]);
    // out of the list means out of the group's data
    expect((await call(group.GET, "bob", { url: `${BASE}/groups/${groupId}`, params: { groupId } })).status).toBe(404);
  });

  it("answers 404 for a group the person has no device in, and 403 for a commit from a device that is not in it", async () => {
    const { groupId } = await pair();
    const c = await register("carol");
    expect((await call(group.GET, "carol", { url: `${BASE}/groups/${groupId}`, params: { groupId } })).status).toBe(404);
    expect((await commitTo("carol", groupId, { deviceId: c.deviceId, epoch: 1, commit: b64(noise(10)) })).status).toBe(404);
    const bobs2 = await register("bob");
    expect((await commitTo("bob", groupId, { deviceId: bobs2.deviceId, epoch: 1, commit: b64(noise(10)) })).status).toBe(403);
    expect((await call(group.GET, "alice", { url: `${BASE}/groups/${randomUUID()}`, params: { groupId: randomUUID() } })).status).toBe(404);
  });

  it("shuts a person out of a server's group as soon as they leave the server", async () => {
    const { groupId, b } = await pair();
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== people.bob.id);
    expect((await call(group.GET, "bob", { url: `${BASE}/groups/${groupId}`, params: { groupId } })).status).toBe(404);
    expect((await call(messages.GET, "bob", { url: `${BASE}/groups/${groupId}/messages`, params: { groupId } })).status).toBe(404);
    expect((await call(groups.GET, "bob", { url: `${BASE}/groups?deviceId=${b.deviceId}` })).data.groups).toEqual([]);
  });

  it("holds the payload limits: commit and welcome sizes, adds and removes per commit", async () => {
    const { a, groupId } = await pair();
    const c = await register("carol");
    const base = { deviceId: a.deviceId, epoch: 1, adds: [], removes: [] };
    expect((await commitTo("alice", groupId, { ...base, commit: b64(noise(COMMIT_MAX_BYTES + 1)) })).status).toBe(400);
    expect((await commitTo("alice", groupId, { ...base, commit: b64(noise(10)), welcome: b64(noise(WELCOME_MAX_BYTES + 1)), adds: [{ deviceId: c.deviceId }] })).status).toBe(400);
    expect((await commitTo("alice", groupId, { ...base, commit: b64(noise(10)), removes: Array.from({ length: 101 }, () => randomUUID()) })).status).toBe(400);
    expect((await commitTo("alice", groupId, { ...base, commit: b64(noise(10)), welcome: b64(noise(5)), adds: Array.from({ length: MAX_ADDS_PER_COMMIT + 1 }, () => ({ deviceId: randomUUID() })) })).status).toBe(400);
    expect((await commitTo("alice", groupId, { ...base, commit: b64(noise(10)), welcome: b64(noise(5)), adds: [{ deviceId: c.deviceId }, { deviceId: c.deviceId }] })).status).toBe(400);
    // one welcome travels with the devices a commit adds, and only then
    expect((await commitTo("alice", groupId, { ...base, commit: b64(noise(10)), adds: [{ deviceId: c.deviceId }] })).status).toBe(400);
    expect((await commitTo("alice", groupId, { ...base, commit: b64(noise(10)), welcome: b64(noise(5)) })).status).toBe(400);
    expect((await commitTo("alice", groupId, { ...base, commit: b64(noise(COMMIT_MAX_BYTES)) })).status).toBe(201);
  });
});

describe("messages", () => {
  it("stores a message, numbers it in order and serves it to the other member", async () => {
    const { a, b, groupId } = await pair();
    const one = await send("alice", groupId, { deviceId: a.deviceId, epoch: 1, clientId: randomUUID(), ciphertext: b64(noise(80)) });
    const two = await send("bob", groupId, { deviceId: b.deviceId, epoch: 1, clientId: randomUUID(), ciphertext: b64(noise(80)) });
    expect([one.status, one.data.seq, two.status, two.data.seq]).toEqual([201, 1, 201, 2]);
    const got = await call(messages.GET, "bob", { url: `${BASE}/groups/${groupId}/messages`, params: { groupId } });
    expect(got.data.messages.map((m: { seq: number }) => m.seq)).toEqual([1, 2]);
    expect(got.data.messages[0]).toEqual({ id: one.data.id, seq: 1, epoch: 1, ciphertext: expect.any(String), createdAt: expect.any(String) });
    expect(Object.keys(got.data.messages[0]).sort()).toEqual(["ciphertext", "createdAt", "epoch", "id", "seq"]);
    const page = await call(messages.GET, "alice", { url: `${BASE}/groups/${groupId}/messages?after=1&limit=1`, params: { groupId } });
    expect(page.data.messages.map((m: { seq: number }) => m.seq)).toEqual([2]);
    expect(page.data.hasMore).toBe(false);
    expect((await call(messages.GET, "alice", { url: `${BASE}/groups/${groupId}/messages?limit=1`, params: { groupId } })).data.hasMore).toBe(true);
  });

  it("is idempotent on clientId: sending twice stores once and answers the same message", async () => {
    const { a, groupId } = await pair();
    const body = { deviceId: a.deviceId, epoch: 1, clientId: randomUUID(), ciphertext: b64(noise(40)) };
    const first = await send("alice", groupId, body);
    const second = await send("alice", groupId, body);
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(second.data).toEqual(first.data);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(1);
    const racing = await Promise.all([1, 2, 3].map(() => send("alice", groupId, { ...body, clientId: randomUUID() })));
    expect(racing.map((r) => r.data.seq).sort()).toEqual([2, 3, 4]);
  });

  it("stops a person who sends faster than the limit with 429 and Retry-After, stores nothing more, and counts each person alone", async () => {
    const { a, b, groupId } = await pair();
    const from = (who: Who, device: Device) => send(who, groupId, { deviceId: device.deviceId, epoch: 1, clientId: randomUUID(), ciphertext: b64(noise(40)) });
    for (let i = 0; i < MESSAGE_RATE.max; i++) expect((await from("alice", a)).status).toBe(201);
    const over = await from("alice", a);
    expect(over.status).toBe(429);
    expect(over.data.error).toEqual(expect.any(String));
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(MESSAGE_RATE.max);
    expect((await from("bob", b)).status).toBe(201);
  });

  it("refuses a message made in an epoch the group has left, with the epoch to catch up to", async () => {
    const { a, groupId } = await pair();
    const r = await send("alice", groupId, { deviceId: a.deviceId, epoch: 0, clientId: randomUUID(), ciphertext: b64(noise(40)) });
    expect(r).toMatchObject({ status: 409, data: { epoch: 1 } });
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);
    expect(db.current.tables.e2eeGroup.rows[0].nextSeq).toBe(BigInt(0));
  });

  it("refuses a sender that is not in the group, and a person who is not in it", async () => {
    const { groupId } = await pair();
    const c = await register("carol");
    const spare = await register("bob");
    const msg = { epoch: 1, clientId: randomUUID(), ciphertext: b64(noise(40)) };
    expect((await send("carol", groupId, { ...msg, deviceId: c.deviceId })).status).toBe(404);
    expect((await send("bob", groupId, { ...msg, deviceId: spare.deviceId })).status).toBe(403);
    expect((await call(messages.GET, "carol", { url: `${BASE}/groups/${groupId}/messages`, params: { groupId } })).status).toBe(404);
  });

  it("holds the size limit and the shape of a message", async () => {
    const { a, groupId } = await pair();
    const msg = { deviceId: a.deviceId, epoch: 1, ciphertext: b64(noise(40)) };
    expect((await send("alice", groupId, { ...msg, clientId: randomUUID(), ciphertext: b64(noise(MESSAGE_MAX_BYTES + 1)) })).status).toBe(400);
    expect((await send("alice", groupId, { ...msg, clientId: "client-1" })).status).toBe(400);
    expect((await send("alice", groupId, { ...msg, clientId: randomUUID(), sender: "alice", type: "text" })).status).toBe(400);
    expect((await send("alice", groupId, { ...msg, clientId: randomUUID(), epoch: -1 })).status).toBe(400);
    expect((await send("alice", groupId, { ...msg, clientId: randomUUID(), ciphertext: b64(noise(MESSAGE_MAX_BYTES)) })).status).toBe(201);
  });
});

describe("pending joins", () => {
  it("lets a server member's device ask to join, lets a member see it, and closes it when the commit adds the device", async () => {
    const { a, groupId } = await pair();
    const c = await register("carol");
    await publish("carol", c);
    const ask = (who: Who, d: Device) => call(pending.POST, who, { method: "POST", url: `${BASE}/groups/${groupId}/pending-joins`, params: { groupId }, body: { deviceId: d.deviceId } });
    expect((await ask("carol", c)).status).toBe(201);
    expect((await ask("carol", c)).status).toBe(200);
    const list = await call(pending.GET, "bob", { url: `${BASE}/groups/${groupId}/pending-joins`, params: { groupId } });
    expect(list.data.pending).toEqual([{ deviceId: c.deviceId, userId: people.carol.id, createdAt: expect.any(String) }]);
    expect((await call(pending.GET, "carol", { url: `${BASE}/groups/${groupId}/pending-joins`, params: { groupId } })).status).toBe(404);
    const claimed = await claimFor("alice", "carol");
    expect(claimed.data.devices[0].deviceId).toBe(c.deviceId);
    expect((await addDevice("alice", a, groupId, 1, c)).status).toBe(201);
    expect(db.current.tables.e2eePendingJoin.rows).toHaveLength(0);
    expect((await ask("carol", c)).status).toBe(409);
  });

  it("refuses a person outside the server, a device that is not theirs, and a group with no server", async () => {
    const { groupId } = await pair();
    const dv = await register("dave");
    const c = await register("carol");
    const ask = (who: Who, d: Device, id = groupId) => call(pending.POST, who, { method: "POST", url: `${BASE}/x`, params: { groupId: id }, body: { deviceId: d.deviceId } });
    expect((await ask("dave", dv)).status).toBe(404);
    expect((await ask("bob", c)).status).toBe(404);
    const loose = await makeGroup("carol", c, null);
    expect((await ask("bob", await register("bob"), loose)).status).toBe(404);
  });

  it("is withdrawn by its own person or declined by the owner or a moderator, and by nobody else", async () => {
    const { groupId } = await pair();
    const c = await register("carol");
    const ask = () => call(pending.POST, "carol", { method: "POST", url: `${BASE}/x`, params: { groupId }, body: { deviceId: c.deviceId } });
    const drop = (who: Who) => call(pendingOne.DELETE, who, { method: "DELETE", url: `${BASE}/x`, params: { groupId, deviceId: c.deviceId } });
    const waiting = () => db.current.tables.e2eePendingJoin.rows.length;
    await ask();
    expect((await drop("dave")).status).toBe(404);
    // Bob is a guest with a device in the group: he reads the list and cannot take from it
    expect(await drop("bob")).toMatchObject({ status: 403, data: { error: "Only the requester, the owner or a moderator of the server declines a request to join" } });
    expect(waiting()).toBe(1);
    expect((await drop("carol")).status).toBe(200);
    expect((await drop("carol")).status).toBe(404);

    await ask();
    expect((await drop("alice")).status).toBe(200);
    expect(waiting()).toBe(0);

    await ask();
    db.current.tables.member.rows.find((m) => m.userId === people.bob.id)!.role = "MODERATOR";
    expect((await drop("bob")).status).toBe(200);
    expect(waiting()).toBe(0);
  });

  it("is not declined by a moderator who has no device in the group", async () => {
    const { groupId } = await pair();
    const c = await register("carol");
    await call(pending.POST, "carol", { method: "POST", url: `${BASE}/x`, params: { groupId }, body: { deviceId: c.deviceId } });
    db.current.tables.member.rows.push({ id: "m5", userId: people.dave.id, serverId: "s1", role: "MODERATOR" });
    const r = await call(pendingOne.DELETE, "dave", { method: "DELETE", url: `${BASE}/x`, params: { groupId, deviceId: c.deviceId } });
    expect(r.status).toBe(404);
    expect(db.current.tables.e2eePendingJoin.rows).toHaveLength(1);
  });
});

describe("blobs", () => {
  const upload = (who: Who, groupId: string, d: Device, bytes: Uint8Array, extra: { contentType?: string; headers?: Record<string, string> } = {}) =>
    call(groupBlobs.POST, who, { method: "POST", url: `${BASE}/groups/${groupId}/blobs?deviceId=${d.deviceId}`, params: { groupId }, raw: bytes, ...extra });

  it("stores encrypted bytes for a member, serves them to members as they were and to nobody else", async () => {
    const { a, groupId } = await pair();
    const bytes = noise(5000);
    const put = await upload("alice", groupId, a, bytes);
    expect(put).toMatchObject({ status: 201, data: { size: 5000 } });
    const got = await call(blob.GET, "bob", { url: `${BASE}/blobs/${put.data.id}`, params: { id: put.data.id } });
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    expect(Buffer.from(got.data).equals(bytes)).toBe(true);
    expect((await call(blob.GET, "carol", { url: `${BASE}/blobs/${put.data.id}`, params: { id: put.data.id } })).status).toBe(404);
    expect((await call(blob.GET, "bob", { url: `${BASE}/blobs/${randomUUID()}`, params: { id: randomUUID() } })).status).toBe(404);
  });

  it("is deleted by the person who stored it and by nobody else", async () => {
    const { a, groupId } = await pair();
    const put = await upload("alice", groupId, a, noise(100));
    const del = (who: Who) => call(blob.DELETE, who, { method: "DELETE", url: `${BASE}/x`, params: { id: put.data.id } });
    expect((await del("bob")).status).toBe(404);
    expect((await del("alice")).status).toBe(200);
    expect((await del("alice")).status).toBe(404);
  });

  it("holds the size limit: 413 above it (declared or not), 415 for another type, 400 for an empty body", async () => {
    const { a, groupId } = await pair();
    expect((await upload("alice", groupId, a, noise(BLOB_MAX_BYTES))).status).toBe(201);
    expect((await upload("alice", groupId, a, noise(BLOB_MAX_BYTES + 1))).status).toBe(413);
    expect((await upload("alice", groupId, a, noise(100), { headers: { "content-length": String(BLOB_MAX_BYTES + 1) } })).status).toBe(413);
    expect((await upload("alice", groupId, a, noise(100), { contentType: "image/png" })).status).toBe(415);
    expect((await upload("alice", groupId, a, new Uint8Array(0))).status).toBe(400);
    expect(db.current.tables.e2eeBlob.rows).toHaveLength(1);
  });

  it("refuses a device that is not in the group and a person who is not", async () => {
    const { groupId } = await pair();
    const c = await register("carol");
    const spare = await register("bob");
    expect((await upload("carol", groupId, c, noise(10))).status).toBe(404);
    expect((await upload("bob", groupId, spare, noise(10))).status).toBe(403);
  });

  it("holds a person to a number of blobs", async () => {
    const { a, groupId } = await pair();
    db.current.tables.e2eeBlob.rows = Array.from({ length: BLOB_QUOTA_COUNT }, () => ({ id: randomUUID(), groupId, userId: people.alice.id, size: 1, data: Buffer.alloc(1) }));
    expect((await upload("alice", groupId, a, noise(10))).status).toBe(409);
  });
});

describe("the key log", () => {
  const append = (who: Who, prevHash: string, entry: Uint8Array = noise(120)) => call(keyLog.POST, who, { method: "POST", url: `${BASE}/key-log`, body: { prevHash, entry: b64(entry) } });
  const head = (who: Who) => (db.current.tables.e2eeKeyLogEntry.rows.filter((r) => r.userId === people[who].id).at(-1)?.hash as Buffer | undefined) ?? KEY_LOG_START;

  it("chains entries by hash, and refuses one that does not follow the head", async () => {
    const entry = noise(120);
    const first = await append("alice", b64(KEY_LOG_START), entry);
    expect(first.status).toBe(201);
    expect(first.data.hash).toBe(createHash("sha256").update(KEY_LOG_START).update(entry).digest("base64url"));
    expect((await append("alice", b64(KEY_LOG_START))).status).toBe(409);
    const late = await append("alice", b64(KEY_LOG_START));
    expect(late.data.head).toBe(first.data.hash);
    expect((await append("alice", first.data.hash)).status).toBe(201);
    // a person's log is their own: Bob starts from nothing
    expect((await append("bob", b64(KEY_LOG_START))).status).toBe(201);
  });

  it("lets two devices appending at once through one at a time", async () => {
    const both = await Promise.all([append("alice", b64(KEY_LOG_START)), append("alice", b64(KEY_LOG_START))]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(db.current.tables.e2eeKeyLogEntry.rows).toHaveLength(1);
  });

  it("is read by the person and by those who share a server, in order and by page, and by nobody else", async () => {
    for (let i = 0; i < 3; i++) expect((await append("alice", b64(head("alice")))).status).toBe(201);
    const read = (who: Who, query = "") => call(userKeyLog.GET, who, { url: `${BASE}/users/${people.alice.id}/key-log${query}`, params: { userId: people.alice.id } });
    const all = await read("bob");
    expect(all.data.entries.map((e: { seq: number }) => e.seq)).toEqual([1, 2, 3]);
    expect(all.data.entries[1].prevHash).toBe(all.data.entries[0].hash);
    const page = await read("alice", "?after=1&limit=1");
    expect(page.data.entries.map((e: { seq: number }) => e.seq)).toEqual([2]);
    expect(page.data.hasMore).toBe(true);
    expect((await read("dave")).status).toBe(404);
    expect((await read("bob", "?limit=0")).status).toBe(400);
  });

  it("holds the entry size and the shape of the hash", async () => {
    expect((await append("alice", b64(KEY_LOG_START), noise(4097))).status).toBe(400);
    expect((await append("alice", b64(noise(31)))).status).toBe(400);
    expect((await append("alice", b64(KEY_LOG_START), noise(4096))).status).toBe(201);
  });
});
