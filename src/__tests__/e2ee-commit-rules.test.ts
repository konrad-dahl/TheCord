// @vitest-environment node
// What keeps a member from wearing out a server's encrypted group: who may commit, five devices to a person and five
// registrations a day, and the seats kept for people with no device in the group. The first part asks the real /api/e2ee routes
// with bytes the server cannot tell from a commit; the last runs the real engine on them. Only the session is faked.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, makeDevice, noise, people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser, openApproved, approve } from "./e2ee-browser-fakes";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));
// The two of a direct conversation may message each other: blocks have their own tests
vi.mock("@/lib/direct", async (importActual) => ({ ...(await importActual<typeof import("@/lib/direct")>()), mayMessage: async () => true }));

import { routeFetch } from "./e2ee-route-fetch";
import * as devices from "@/app/api/e2ee/devices/route";
import * as deviceOne from "@/app/api/e2ee/devices/[deviceId]/route";
import * as commits from "@/app/api/e2ee/groups/[groupId]/commits/route";
import { E2eeApi } from "@/lib/e2ee/api";
import { fromB64u, readFrames, text, toB64u } from "@/lib/e2ee/bytes";
import type { E2eeEngine } from "@/lib/e2ee/engine";
import { identityFromSeed, LOG_KIND, signLogEntry, verifyCertificate } from "@/lib/e2ee/identity";
import { Vault } from "@/lib/e2ee/vault";
import { TOO_MANY_TIMES } from "@/lib/limits";
import { MAX_GROUP_DEVICES, MAX_LIVE_DEVICES } from "@/lib/e2ee-server/limits";

const BASE = "http://localhost/api/e2ee";
const S = "5ca1e100-0000-4000-8000-000000000009";
const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;
const D = people.dave.id;
type Device = ReturnType<typeof makeDevice>;

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push(
    { id: "m1", userId: A, serverId: S, role: "OWNER" },
    { id: "m2", userId: B, serverId: S, role: "GUEST" },
    { id: "m3", userId: C, serverId: S, role: "MODERATOR" },
    { id: "m4", userId: D, serverId: S, role: "GUEST" },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// ---- rows put straight in the database ----

const rows = () => db.current.tables;
/** A live device of a person, without going through the registration and its limits. */
function device(userId: string): string {
  const id = randomUUID();
  rows().e2eeDevice.rows.push({ id, userId, certificate: Buffer.from(noise(100)), createdAt: new Date(), revokedAt: null });
  return id;
}
function group(serverId: string | null, extra: Record<string, unknown> = {}): string {
  const id = randomUUID();
  rows().e2eeGroup.rows.push({ id, serverId, channelId: null, closedAt: null, closedChannelId: null, restartedAt: null, firstSeq: BigInt(0), unstoredById: null, epoch: BigInt(0), nextSeq: BigInt(0), createdAt: new Date(), ...extra });
  return id;
}
/** Puts a new device of each of these people in the group and answers the devices. */
function seat(groupId: string, ...userIds: string[]): string[] {
  return userIds.map((userId) => {
    const deviceId = device(userId);
    rows().e2eeGroupMember.rows.push({ groupId, deviceId, userId, addedEpoch: BigInt(0), cursorSeq: BigInt(0), cursorEpoch: BigInt(0), createdAt: new Date() });
    return deviceId;
  });
}
const epochOf = (groupId: string) => Number(rows().e2eeGroup.rows.find((g) => g.id === groupId)!.epoch);
const roster = (groupId: string) => rows().e2eeGroupMember.rows.filter((r) => r.groupId === groupId).map((r) => r.deviceId as string);
const leaveServer = (userId: string) => (rows().member.rows = rows().member.rows.filter((m) => m.userId !== userId));

/** One commit in the group's epoch from a person's device: junk to the server either way, which is all it can see. */
function commit(who: Who, groupId: string, from: string, change: { adds?: string[]; removes?: string[] } = {}, size = 100) {
  const adds = change.adds ?? [];
  return call(commits.POST, who, {
    method: "POST",
    url: `${BASE}/groups/${groupId}/commits`,
    params: { groupId },
    body: { deviceId: from, epoch: epochOf(groupId), commit: b64(noise(size)), adds: adds.map((deviceId) => ({ deviceId })), removes: change.removes ?? [], ...(adds.length ? { welcome: b64(noise(300)) } : {}) },
  });
}

/** The server's group with a device of the owner, the member bob, the moderator carol and the member dave. */
function serverGroup() {
  const groupId = group(S);
  const [alice, bob, carol, dave] = seat(groupId, A, B, C, D);
  return { groupId, alice, bob, carol, dave };
}

describe("who may commit in a server's group", () => {
  it("refuses a member an empty commit, an add and a removal of their own device and junk, and the epoch holds", async () => {
    const { groupId, bob, dave } = serverGroup();
    const second = device(B);
    const before = roster(groupId);
    const attempts = [
      commit("bob", groupId, bob),
      commit("bob", groupId, bob, {}, 4000),
      commit("bob", groupId, bob, { adds: [second] }),
      commit("bob", groupId, bob, { removes: [bob] }),
      commit("bob", groupId, bob, { adds: [second], removes: [bob] }),
      commit("bob", groupId, bob, { adds: [device(D)] }),
      commit("bob", groupId, bob, { removes: [dave] }),
    ];
    for (const answer of await Promise.all(attempts)) expect(answer.status, JSON.stringify(answer.data)).toBe(403);
    expect(epochOf(groupId)).toBe(0);
    expect(roster(groupId)).toEqual(before);
    expect(rows().e2eeCommit.rows).toEqual([]);
    expect(rows().e2eeWelcome.rows).toEqual([]);
  });

  it("takes from a member the removal that is owed, and nothing riding on it", async () => {
    const { groupId, bob, dave } = serverGroup();
    const second = device(B);
    leaveServer(D);
    expect((await commit("bob", groupId, bob, { adds: [second], removes: [dave] })).status).toBe(403);
    expect((await commit("bob", groupId, bob, { removes: [dave, bob] })).status).toBe(403);
    expect(epochOf(groupId)).toBe(0);
    expect((await commit("bob", groupId, bob, { removes: [dave] })).status).toBe(201);
    expect(epochOf(groupId)).toBe(1);
    expect(roster(groupId)).not.toContain(dave);
    // Paid: the same member has nothing left to commit
    expect((await commit("bob", groupId, bob)).status).toBe(403);
  });

  it.each([
    ["the owner", "alice" as const, "alice" as const],
    ["a moderator", "carol" as const, "carol" as const],
  ])("takes every kind of commit from %s", async (_, who, seatOf) => {
    const g = serverGroup();
    const from = g[seatOf];
    const own = device(people[who].id);
    const theirs = device(B);
    expect((await commit(who, g.groupId, from)).status).toBe(201);
    expect((await commit(who, g.groupId, from, {}, 4000)).status).toBe(201);
    expect((await commit(who, g.groupId, from, { adds: [own] })).status).toBe(201);
    expect((await commit(who, g.groupId, from, { removes: [own] })).status).toBe(201);
    expect((await commit(who, g.groupId, from, { adds: [theirs] })).status).toBe(201);
    expect((await commit(who, g.groupId, from, { removes: [theirs] })).status).toBe(201);
    expect((await commit(who, g.groupId, from, { removes: [g.dave] })).status).toBe(201);
    expect(epochOf(g.groupId)).toBe(7);
  });

  it("lets a member add their own device when no admin has a device in the group, and nothing else", async () => {
    const groupId = group(S);
    const [bob, dave] = seat(groupId, B, D);
    const second = device(B);
    expect((await commit("bob", groupId, bob)).status).toBe(403);
    expect((await commit("bob", groupId, bob, { removes: [bob] })).status).toBe(403);
    expect((await commit("bob", groupId, bob, { adds: [second], removes: [bob] })).status).toBe(403);
    expect((await commit("bob", groupId, bob, { removes: [dave] })).status).toBe(403);
    expect((await commit("bob", groupId, bob, { adds: [device(D)] })).status).toBe(403);
    expect((await commit("bob", groupId, bob, { adds: [second] })).status).toBe(201);
    // An admin's device in the group ends that
    seat(groupId, C);
    expect((await commit("bob", groupId, bob, { adds: [device(B)] })).status).toBe(403);
  });

  it("decides from the role at the time of the request", async () => {
    const { groupId, bob, carol } = serverGroup();
    rows().member.rows.find((m) => m.userId === B)!.role = "MODERATOR";
    rows().member.rows.find((m) => m.userId === C)!.role = "GUEST";
    expect((await commit("bob", groupId, bob)).status).toBe(201);
    expect((await commit("carol", groupId, carol)).status).toBe(403);
  });

  it("holds the same in a private channel's group, where a person taken off the list is owed a removal", async () => {
    rows().channel.rows.push({ id: "private", serverId: S, name: "board", isPrivate: true, createdAt: new Date() });
    for (const memberId of ["m1", "m2", "m4"]) rows().channelMember.rows.push({ channelId: "private", memberId });
    const groupId = group(S, { channelId: "private" });
    const [, bob, dave] = seat(groupId, A, B, D);
    expect((await commit("bob", groupId, bob)).status).toBe(403);
    expect((await commit("bob", groupId, bob, { removes: [dave] })).status).toBe(403);
    rows().channelMember.rows = rows().channelMember.rows.filter((r) => r.memberId !== "m4");
    expect((await commit("bob", groupId, bob, { removes: [dave] })).status).toBe(201);
  });

  it("leaves a direct conversation and a person's own devices as they were", async () => {
    const own = group(null);
    const [mine] = seat(own, B);
    const second = device(B);
    expect((await commit("bob", own, mine)).status).toBe(201);
    expect((await commit("bob", own, mine, { adds: [second] })).status).toBe(201);
    expect((await commit("bob", own, mine, { removes: [second] })).status).toBe(201);

    const direct = group(null);
    const [bobs] = seat(direct, B, D);
    rows().conversation.rows.push({ id: "conv", userOneId: B, userTwoId: D });
    rows().e2eeDirect.rows.push({ conversationId: "conv", groupId: direct });
    const theirs = device(D);
    expect((await commit("bob", direct, bobs)).status).toBe(201);
    expect((await commit("bob", direct, bobs, { adds: [theirs] })).status).toBe(201);
    expect((await commit("bob", direct, bobs, { adds: [device(B)] })).status).toBe(201);
    expect((await commit("bob", direct, bobs, { removes: [theirs] })).status).toBe(403); // another person's, who still qualifies
  });

  it("stores nothing that says who committed: no new column, and none in a commit's row", async () => {
    const schema = readFileSync(path.resolve(__dirname, "../../prisma/schema.prisma"), "utf8");
    const fields = (model: string) => [...new RegExp(`^model ${model} \\{\\n([\\s\\S]*?)^\\}`, "m").exec(schema)![1].matchAll(/^ {2}(\w+)\s/gm)].map((m) => m[1]);
    expect(fields("E2eeCommit")).toEqual(["groupId", "group", "epoch", "commit", "createdAt"]);
    const { groupId, alice } = serverGroup();
    expect((await commit("alice", groupId, alice)).status).toBe(201);
    expect(Object.keys(rows().e2eeCommit.rows[0]).sort()).toEqual(["commit", "createdAt", "epoch", "groupId"]);
  });
});

// ---- five devices, five registrations a day ----

const register = (who: Who, d: Device = makeDevice()) => call(devices.POST, who, { method: "POST", url: `${BASE}/devices`, body: d });
const revoke = (who: Who, deviceId: string) => call(deviceOne.DELETE, who, { method: "DELETE", url: `${BASE}/devices/${deviceId}`, params: { deviceId } });
const live = (userId: string) => rows().e2eeDevice.rows.filter((d) => d.userId === userId && !d.revokedAt);
const DAY = 24 * 60 * 60_000;

describe("the devices of one person", () => {
  it("are five at most: a sixth is refused", async () => {
    expect(MAX_LIVE_DEVICES).toBe(5);
    for (let i = 0; i < 5; i++) expect((await register("alice")).status).toBe(201);
    const sixth = await register("alice");
    expect(sixth.status).toBe(409);
    expect(sixth.data.error).toBe("A person can have at most 5 devices");
    expect(live(A)).toHaveLength(5);
  });

  it("are five at most when ten are registered at the same moment", async () => {
    const answers = await Promise.all(Array.from({ length: 10 }, () => register("alice")));
    expect(answers.map((a) => a.status).sort()).toEqual([201, 201, 201, 201, 201, 409, 409, 409, 409, 409]);
    expect(live(A)).toHaveLength(5);
  });

  it("can be revoked by a person who has eight from before, who can add none until there are fewer than five", async () => {
    const eight = Array.from({ length: 8 }, () => device(A));
    expect((await register("alice")).status).toBe(409);
    for (const id of eight.slice(0, 3)) expect((await revoke("alice", id)).status).toBe(200);
    expect((await register("alice")).status).toBe(409);
    expect((await revoke("alice", eight[3])).status).toBe(200);
    expect((await register("alice")).status).toBe(201);
  });

  it("are registered five times a day at most, whatever was revoked in between", async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const first = makeDevice();
    expect((await register("alice", first)).status).toBe(201);
    // A request that registers nothing uses none of the five
    expect((await register("alice", first)).status).toBe(409);
    expect((await revoke("alice", first.deviceId)).status).toBe(200);
    for (let i = 0; i < 4; i++) {
      const d = makeDevice();
      expect((await register("alice", d)).status).toBe(201);
      expect((await revoke("alice", d.deviceId)).status).toBe(200);
    }
    const sixth = await register("alice");
    expect(sixth.status).toBe(429);
    expect(sixth.data.error).toBe(TOO_MANY_TIMES);
    expect(Number(sixth.headers.get("retry-after"))).toBe(DAY / 1000);
    expect(live(A)).toHaveLength(0);
    expect((await register("bob")).status).toBe(201); // another person's count is their own
    clock.mockReturnValue(start + DAY);
    expect((await register("alice")).status).toBe(201);
  });
});

// ---- seats ----

/** Fills the group up to `size` devices with other members of the server, a device each. */
function fillTo(groupId: string, size: number) {
  for (let i = 0; roster(groupId).length < size; i++) {
    rows().member.rows.push({ id: `filler-${i}`, userId: `u-filler-${i}`, serverId: S, role: "GUEST" });
    seat(groupId, `u-filler-${i}`);
  }
}

describe("the seats of a server's group", () => {
  /** The owner and bob are in, carol and dave are not there to be waited for, and one newcomer is. */
  function nearlyFull(size: number) {
    leaveServer(C);
    leaveServer(D);
    const groupId = group(S);
    const [alice] = seat(groupId, A, B);
    rows().member.rows.push({ id: "new", userId: "u-new", serverId: S, role: "GUEST" });
    fillTo(groupId, size);
    return { groupId, alice, newcomer: device("u-new") };
  }

  it("takes a second device while a seat stays for everyone without one", async () => {
    const { groupId, alice } = nearlyFull(MAX_GROUP_DEVICES - 2);
    expect((await commit("alice", groupId, alice, { adds: [device(B)] })).status).toBe(201);
  });

  it("refuses a second device when only kept seats are left, and lets the newcomer's first in", async () => {
    const { groupId, alice, newcomer } = nearlyFull(MAX_GROUP_DEVICES - 1);
    const refused = await commit("alice", groupId, alice, { adds: [device(B)] });
    expect(refused.status).toBe(409);
    expect(refused.data).toMatchObject({ code: "group_full" });
    expect((await commit("alice", groupId, alice, { adds: [device(A)] })).status).toBe(409); // the owner's own as well
    expect(epochOf(groupId)).toBe(0);
    expect((await commit("alice", groupId, alice, { adds: [newcomer] })).status).toBe(201);
    expect(roster(groupId)).toHaveLength(MAX_GROUP_DEVICES);
  });

  it("counts a newcomer's second device in one commit as a further one", async () => {
    const { groupId, alice, newcomer } = nearlyFull(MAX_GROUP_DEVICES - 2);
    rows().member.rows.push({ id: "other", userId: "u-other", serverId: S, role: "GUEST" });
    expect((await commit("alice", groupId, alice, { adds: [newcomer, device("u-new")] })).status).toBe(409);
    expect((await commit("alice", groupId, alice, { adds: [newcomer] })).status).toBe(201);
  });

  it("keeps a private channel's seats for the people listed on it and no others", async () => {
    rows().channel.rows.push({ id: "private", serverId: S, name: "board", isPrivate: true, createdAt: new Date() });
    for (const memberId of ["m1", "m2"]) rows().channelMember.rows.push({ channelId: "private", memberId });
    const groupId = group(S, { channelId: "private" });
    const [alice] = seat(groupId, A, B);
    // carol and dave are members of the server with no device here, and are not listed: nothing is kept for them
    for (let i = 0; roster(groupId).length < MAX_GROUP_DEVICES - 1; i++) seat(groupId, B);
    expect((await commit("alice", groupId, alice, { adds: [device(B)] })).status).toBe(201);
  });
});

// ---- the engine on these routes ----

describe("the engine under these rules", () => {
  const browsers: Partial<Record<Who, Browser>> = {};
  beforeEach(() => {
    for (const who of Object.keys(browsers)) delete browsers[who as Who];
    rows().member.rows = rows().member.rows.filter((m) => m.userId === A || m.userId === B);
  });

  async function first(who: Who) {
    const browser = (browsers[who] = newBrowser());
    const engine = await openTab(browser, routeFetch(who), { profile: who });
    return { browser, engine, ...(await provision(engine)) };
  }
  /** A further device of the person, certified by one they have. */
  async function further(who: Who, by: E2eeEngine) {
    const browser = newBrowser();
    const engine = await openTab(browser, routeFetch(who), { profile: who });
    await engine.open();
    const { code } = await engine.requestEnrolment();
    await by.approveEnrolment(code);
    const { deviceId } = await engine.completeEnrolment();
    await engine.open();
    return { browser, engine, deviceId };
  }
  const commitCount = () => rows().e2eeCommit.rows.length;

  it("has a member's new device admitted by an admin's, and it reads what is sent from then on", async () => {
    const alice = await first("alice");
    const bob = await first("bob");
    const { groupId } = await openApproved(alice.engine, S, [A, B]);
    await bob.engine.channels.open(S);
    const laptop = await further("bob", bob.engine);

    // Neither the member's new device nor the old one puts it in: it asks
    const before = commitCount();
    expect(await laptop.engine.channels.open(S)).toMatchObject({ joined: false });
    await bob.engine.channels.open(S);
    await bob.engine.channels.syncDevices(S, [A, B]);
    expect(commitCount()).toBe(before);
    expect(roster(groupId!)).not.toContain(laptop.deviceId);

    // The admin's page was not open when it asked: opening it answers
    expect((await alice.engine.channels.open(S, { members: [A, B] })).admitted).toEqual([laptop.deviceId]);
    expect(await laptop.engine.channels.open(S)).toMatchObject({ joined: true });
    await alice.engine.channels.send(S, "general", { text: "welcome, laptop" });
    await laptop.engine.channels.receive(S);
    expect((await laptop.engine.channels.messages(S, "general")).map((m) => m.text)).toEqual(["welcome, laptop"]);
  });

  it("lets a member's device add their own other one when no admin is in the group", async () => {
    const alice = await first("alice");
    const bob = await first("bob");
    const { groupId } = await openApproved(alice.engine, S, [A, B]);
    await bob.engine.channels.open(S);
    rows().member.rows.find((m) => m.userId === A)!.role = "GUEST";
    const laptop = await further("bob", bob.engine);
    await bob.engine.channels.open(S);
    expect(roster(groupId!)).toContain(laptop.deviceId);
  });

  it("removes what is owed before it admits", async () => {
    const alice = await first("alice");
    const bob = await first("bob");
    const { groupId } = await openApproved(alice.engine, S, [A, B]);
    await bob.engine.channels.open(S);
    rows().member.rows.push({ id: "m3", userId: C, serverId: S, role: "GUEST" });
    const carol = await first("carol");
    await carol.engine.requestJoin(groupId!);
    leaveServer(B);
    const before = commitCount();
    await approve(alice.engine, groupId!, C);
    expect((await alice.engine.admitPending(groupId!)).added).toEqual([carol.deviceId]);
    expect(commitCount()).toBe(before + 2);
    expect(rows().e2eeWelcome.rows.map((w) => w.deviceId)).toEqual([carol.deviceId]);
    expect(roster(groupId!).sort()).toEqual([alice.deviceId, carol.deviceId].sort());
  });

  it("gets one device of a newcomer in where the second finds no seat, and goes on to the next person", async () => {
    const alice = await first("alice");
    const { groupId } = await alice.engine.createGroup(S);
    const bob = await first("bob");
    const bobsSecond = await further("bob", bob.engine);
    rows().member.rows.push({ id: "m3", userId: C, serverId: S, role: "GUEST" });
    const carol = await first("carol");
    await bob.engine.requestJoin(groupId);
    await bobsSecond.engine.requestJoin(groupId);
    await carol.engine.requestJoin(groupId);
    // Two seats left for two people: bob's two devices would take carol's
    fillTo(groupId, MAX_GROUP_DEVICES - 2);
    await approve(alice.engine, groupId, B, C);
    expect((await alice.engine.admitPending(groupId)).added).toHaveLength(2);
    const users = rows().e2eeGroupMember.rows.filter((r) => r.groupId === groupId).map((r) => r.userId);
    expect(users.filter((u) => u === B)).toHaveLength(1);
    expect(users.filter((u) => u === C)).toHaveLength(1);
    expect((await carol.engine.joinWelcomesNow()).map((g) => g.groupId)).toContain(groupId);
  });

  it("takes a device away from a person with eight, and adds none", async () => {
    const alice = await first("alice");
    // Seven more than this one, from before the cap: listed under her own signature and live on the server
    const api = new E2eeApi(routeFetch("alice"));
    const [metaBytes] = readFrames(await new Vault(alice.browser.keys).open("alice", (await alice.browser.store.read("alice"))!));
    const identity = await identityFromSeed(fromB64u((JSON.parse(text(metaBytes)) as { identitySeed: string }).identitySeed));
    const log = (await api.keyLog(A, 0)).entries;
    const old = Array.from({ length: 7 }, () => ({ deviceId: device(A), deviceKey: new Uint8Array(noise(32)) }));
    const own = fromB64u((await api.userDevices(A)).find((d) => d.deviceId === alice.deviceId)!.certificate);
    const certificate = await verifyCertificate(own, { userId: A, identityKey: identity.publicKey, deviceId: alice.deviceId });
    const entry = await signLogEntry(identity, { kind: LOG_KIND.devices, userId: A, version: log.length + 1, devices: [{ deviceId: alice.deviceId, deviceKey: certificate.deviceKey }, ...old], at: Date.now() });
    expect((await api.appendKeyLog(log[log.length - 1].hash, toB64u(entry))).ok).toBe(true);
    expect(await alice.engine.devices()).toHaveLength(8);

    const asking = await openTab(newBrowser(), routeFetch("alice"), { profile: "alice" });
    await asking.open();
    const { code } = await asking.requestEnrolment();
    await expect(alice.engine.approveEnrolment(code)).rejects.toThrow("at most 5 devices");

    await alice.engine.revokeDevice(old[0].deviceId);
    expect(await alice.engine.devices()).toHaveLength(7);
  });

  it.each([
    ["restores with the recovery key and removes the others", "restore"],
    ["starts over with a new identity", "reset"],
  ])("gets a new device in for a person with five, who %s", async (_, way) => {
    const alice = await first("alice");
    for (let i = 0; i < 4; i++) device(A);
    const browser = newBrowser();
    const engine = await openTab(browser, routeFetch("alice"), { profile: "alice" });
    const { deviceId } = await engine.open();
    if (way === "restore") await engine.restoreWithRecoveryKey(alice.recoveryKey!, { revokeOthers: true });
    else {
      await engine.beginSetup();
      await engine.completeSetup({ acknowledged: true });
    }
    expect(live(A).map((d) => d.id)).toEqual([deviceId]);
  });

  it("holds a member's message while a revoked device they never saw is in the tree, and sends it once an admin's took it out", async () => {
    const alice = await first("alice");
    const bob = await first("bob");
    const { groupId } = await openApproved(alice.engine, S, [A, B]);
    await bob.engine.channels.open(S);
    const phone = await further("alice", alice.engine);
    await alice.engine.addDevices(groupId!, A);
    // Gone from the server and the signed list, with the commit still to be made
    vi.spyOn(alice.engine, "removeDevices").mockRejectedValueOnce(new Error("offline"));
    await alice.engine.revokeDevice(phone.deviceId);

    const before = commitCount();
    const stored = rows().e2eeMessage.rows.length;
    expect(await bob.engine.send(groupId!, bytes("later"))).toMatchObject({ queued: true });
    expect(commitCount()).toBe(before);
    expect(rows().e2eeMessage.rows).toHaveLength(stored);
    await alice.engine.receive(groupId!);
    await bob.engine.receive(groupId!);
    expect((await alice.engine.receive(groupId!)).map((m) => str(m.plaintext))).toContain("later");
  });
});
