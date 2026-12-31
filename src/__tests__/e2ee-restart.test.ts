// @vitest-environment node
// The owner's restart of a broken encrypted group, on the real engine (the OpenMLS module) and the real routes over the in-memory
// database: who may do it, the closed group that takes nothing more, the new one that works with the devices added again, what a
// device keeps and still fetches, and what a person who was cut off cannot get.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, noise, people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser, openApproved, approve } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import type { E2eeEngine } from "@/lib/e2ee/engine";
import { resetLimits } from "@/lib/limits";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { POST as restartRoute } from "@/app/api/servers/[id]/e2ee/restart/route";
import * as messageRoute from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as commitRoute from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as pendingRoute from "@/app/api/e2ee/groups/[groupId]/pending-joins/route";
import * as serverGroupsRoute from "@/app/api/e2ee/servers/[serverId]/groups/route";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const S = "5ca1e100-0000-4000-8000-000000000009";
const GENERAL = "general-channel";
const PRIVATE = "private-channel";
const id = (who: Who) => people[who].id;
const MEMBERS = [id("alice"), id("bob"), id("carol")];

const browsers: Record<string, Browser> = {};
const tabs: Record<string, Promise<E2eeEngine>> = {};
const device = (who: Who) =>
  (tabs[who] ??= (async () => {
    const engine = await openTab((browsers[who] ??= newBrowser()), routeFetch(who), { profile: who });
    await provision(engine);
    return engine;
  })());

/** Alice is the owner, Bob a moderator, Carol a guest; Alice, Bob and Carol are listed on the private channel. */
beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.mocked(requireFreshProof).mockResolvedValue(null);
  for (const key of Object.keys(browsers)) delete browsers[key];
  for (const key of Object.keys(tabs)) delete tabs[key];
  const t = db.current.tables;
  t.server.rows.push({ id: S, ownerId: id("alice"), isRestricted: false });
  t.member.rows.push(
    { id: "m1", userId: id("alice"), serverId: S, role: "OWNER", createdAt: new Date("2026-01-01") },
    { id: "m2", userId: id("bob"), serverId: S, role: "MODERATOR", createdAt: new Date("2026-01-01") },
    { id: "m3", userId: id("carol"), serverId: S, role: "GUEST", createdAt: new Date("2026-01-01") },
  );
  t.channel.rows.push({ id: GENERAL, serverId: S, name: "general", isPrivate: false }, { id: PRIVATE, serverId: S, name: "private", isPrivate: true });
  for (const memberId of ["m1", "m2", "m3"]) t.channelMember.rows.push({ channelId: PRIVATE, memberId });
});
afterEach(() => vi.unstubAllEnvs());

const row = (groupId: string) => db.current.tables.e2eeGroup.rows.find((g) => g.id === groupId)!;
const openGroups = () => db.current.tables.e2eeGroup.rows.filter((g) => g.serverId === S && g.closedAt === null);

const restart = (who: Who, groupId: string, body: Record<string, unknown> = { acknowledged: true, groupId }, serverId = S) =>
  call(restartRoute, who, { url: `http://localhost/api/servers/${serverId}/e2ee/restart`, method: "POST", params: { id: serverId }, headers: { origin: "http://localhost" }, body: JSON.stringify(body) });

/** Alice makes the server's group with everyone in it; Bob and Carol join from their welcome. */
async function serverWorld() {
  const [a, b, c] = [await device("alice"), await device("bob"), await device("carol")];
  const { groupId } = await openApproved(a, S, MEMBERS);
  await b.channels.open(S);
  await c.channels.open(S);
  return { a, b, c, old: groupId! };
}

/** After a restart: Alice opens (which makes the new group), lets in each of the people she is shown, and they join it. */
async function reopen(a: E2eeEngine, ...others: E2eeEngine[]) {
  const made = await a.channels.open(S, { members: MEMBERS });
  const shown = (await a.people.waiting(S, { members: MEMBERS })).filter((p) => p.before);
  expect(shown.map((p) => p.userId)).toEqual(MEMBERS.filter((m) => m !== id("alice")));
  for (const { userId, key } of shown) {
    await a.people.approve(S, userId, key!);
    await a.people.carryOut(S, userId);
    // A person takes longer over each of them than a test does
    resetLimits();
  }
  const joined = [];
  for (const other of others) joined.push(await other.channels.open(S));
  return { made, joined };
}

const texts = async (engine: E2eeEngine) => (await engine.channels.messages(S, GENERAL)).map((m) => m.text);
const say = (engine: E2eeEngine, text: string) => engine.channels.send(S, GENERAL, { text });
const read = (engine: E2eeEngine) => engine.channels.receive(S);

/** A commit nobody can take in, stored as the next one of a group: what a broken group looks like. */
function breakGroup(groupId: string) {
  const group = row(groupId);
  db.current.tables.e2eeCommit.rows.push({ groupId, epoch: group.epoch, commit: Buffer.from(noise(64)), createdAt: new Date() });
  group.epoch += BigInt(1);
}

describe("who may restart", () => {
  it("is the owner alone: a moderator, a member and a stranger are refused and nothing changes", async () => {
    const { old } = await serverWorld();
    for (const who of ["bob", "carol", "dave"] as const) {
      const refused = await restart(who, old);
      expect(refused.status, who).toBe(403);
    }
    expect(row(old).closedAt).toBeNull();
    expect(db.current.tables.auditEntry.rows).toHaveLength(0);
  });

  it("needs a fresh second step and the word that the person understood", async () => {
    const { old } = await serverWorld();
    const { NextResponse } = await import("next/server");
    vi.mocked(requireFreshProof).mockResolvedValueOnce(NextResponse.json({ error: "reverification_required" }, { status: 403 }));
    expect((await restart("alice", old)).data).toEqual({ error: "reverification_required" });
    expect((await restart("alice", old, { groupId: old })).status).toBe(400);
    expect(row(old).closedAt).toBeNull();
  });

  it("writes one audit entry, tells the members, and does a group once", async () => {
    const { old } = await serverWorld();
    const heard: Record<string, DirectEvent[]> = {};
    const off = MEMBERS.map((person) => subscribeUser(person, (event) => event.type === "e2ee.group.restarted" && (heard[person] ??= []).push(event)));
    expect((await restart("alice", old)).status).toBe(200);
    const again = await restart("alice", old);
    off.forEach((stop) => stop());

    expect(again.status).toBe(409);
    expect(again.data).toEqual({ error: "no_open_group" });
    expect(db.current.tables.auditEntry.rows).toEqual([expect.objectContaining({ serverId: S, action: "E2EE_RESTART", actorId: id("alice"), targetId: null })]);
    for (const person of MEMBERS) expect(heard[person]).toEqual([{ type: "e2ee.group.restarted", serverId: S }]);
    expect(row(old)).toMatchObject({ closedAt: expect.any(Date), restartedAt: expect.any(Date), channelId: null, closedChannelId: null });
  });

  it("is not there while the encryption is off, and takes no group of another server", async () => {
    const { old } = await serverWorld();
    db.current.tables.server.rows.push({ id: "other", ownerId: id("alice"), isRestricted: false });
    expect((await restart("alice", old, undefined, "other")).status).toBe(409);
    vi.stubEnv("E2EE_ENABLED", "false");
    expect((await restart("alice", old)).status).toBe(404);
    expect(row(old).closedAt).toBeNull();
  });
});

describe("the server's group, restarted", () => {
  it("takes no commit, no message and no join any more", async () => {
    const { a, old } = await serverWorld();
    const { deviceId } = await a.whoami();
    const epoch = Number(row(old).epoch);
    const seq = row(old).nextSeq;
    await restart("alice", old);

    const post = (handler: unknown, path: string, body: unknown) =>
      call(handler as never, "alice", { url: `http://localhost/api/e2ee/groups/${old}/${path}`, method: "POST", params: { groupId: old }, headers: { origin: "http://localhost" }, body: JSON.stringify(body) });
    const commit = await post(commitRoute.POST, "commits", { deviceId, epoch, commit: b64(noise(32)), adds: [], removes: [] });
    const message = await post(messageRoute.POST, "messages", { deviceId, epoch, clientId: "8b1d0c6e-0000-4000-8000-000000000001", ciphertext: b64(noise(64)) });
    expect([commit.status, commit.data.code]).toEqual([409, "group_closed"]);
    expect([message.status, message.data.code]).toEqual([409, "group_closed"]);
    expect((await post(pendingRoute.POST, "pending-joins", { deviceId })).status).toBe(404);
    expect(row(old).epoch).toBe(BigInt(epoch));
    expect(row(old).nextSeq).toBe(seq);
    // A page that has not heard of the restart gets a failure, not a loop, and nothing it sent is left to go later
    await expect(say(a, "into the closed group")).rejects.toMatchObject({ status: 409 });
    expect(await a.waiting(old)).toEqual([]);
    await read(a);
  });

  it("is replaced by a new one that works with the devices added again, and the history stays in order", async () => {
    const { a, b, c, old } = await serverWorld();
    await say(a, "one");
    await say(b, "two");
    for (const engine of [a, b, c]) await read(engine);
    await restart("alice", old);

    const { made, joined } = await reopen(a, b, c);
    expect(made).toMatchObject({ joined: true, made: true, replaced: true });
    expect(made.groupId).not.toBe(old);
    expect(joined.map((j) => [j.joined, j.groupId])).toEqual([[true, made.groupId], [true, made.groupId]]);
    expect(openGroups()).toHaveLength(1);
    // The numbers go on from the closed group's, so what a device holds stays before what comes now
    expect(row(made.groupId!).firstSeq).toBe(row(old).nextSeq);

    await say(c, "three");
    for (const engine of [a, b]) await read(engine);
    await say(a, "four");
    for (const engine of [b, c]) await read(engine);
    for (const engine of [a, b, c]) expect(await texts(engine)).toEqual(["one", "two", "three", "four"]);
  });

  it("is unread after the restart as before it, and counts nothing of the closed group again", async () => {
    const { a, b, old } = await serverWorld();
    await say(a, "one");
    await read(b);
    await b.channels.markRead(S, GENERAL);
    await restart("alice", old);
    await reopen(a, b);
    // Who is in the new group was said to it, and is not a message to read
    await read(b);
    expect(await b.channels.unread(S)).toMatchObject({ pending: 0, channels: {} });
    await say(a, "two");
    await read(b);
    expect((await b.channels.unread(S)).channels[GENERAL]).toMatchObject({ count: 1 });
  });

  it("still gives a device that was away what it had not fetched, before it moves on", async () => {
    const { a, b, c, old } = await serverWorld();
    await say(a, "sent while Carol was away");
    await restart("alice", old);
    await reopen(a, b);
    await say(a, "after the restart");

    await c.channels.open(S);
    await read(c);
    expect(await texts(c)).toEqual(["sent while Carol was away", "after the restart"]);
  });

  it("gives a device what came before a commit nobody can process, and moves it to the new group", async () => {
    const { a, b, c, old } = await serverWorld();
    await say(a, "before the break");
    await read(b);
    breakGroup(old);
    // The group is broken for whoever has not passed the bad commit
    await expect(read(c)).rejects.toThrow();
    await restart("alice", old);
    const { joined } = await reopen(a, b, c);

    expect(joined.every((j) => j.joined)).toBe(true);
    await say(c, "it works again");
    for (const engine of [a, b]) await read(engine);
    for (const engine of [a, b, c]) expect(await texts(engine)).toEqual(["before the break", "it works again"]);
  });

  it("carries over a message that waited for the closed group", async () => {
    const { a, b, c, old } = await serverWorld();
    await restart("alice", old);
    // Carol is removed afterwards, so Bob's send finds a removal owed that the closed group cannot take: the message waits
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== id("carol"));
    expect(await say(b, "written before Bob heard of it")).toMatchObject({ queued: true });
    void c;

    await a.channels.open(S, { members: [id("alice"), id("bob")] });
    await approve(a, openGroups()[0].id as string, id("bob"));
    await a.people.carryOut(S, id("bob"));
    await b.channels.open(S);
    expect(await b.waiting(old)).toEqual([]);
    await read(a);
    expect(await texts(a)).toEqual(["written before Bob heard of it"]);
    expect(await texts(b)).toEqual(["written before Bob heard of it"]);
  });

  it("can be restarted again, and a new group nobody finished can still be replaced", async () => {
    const { a, b, old } = await serverWorld();
    await say(a, "one");
    await read(b);
    await restart("alice", old);

    // A page that closed right after asking: the group stands at the numbers it began with and nobody holds it
    const { deviceId } = await a.whoami();
    const groups = await import("@/app/api/e2ee/groups/route");
    const stranded = "8b1d0c6e-0000-4000-8000-0000000000aa";
    const post = (body: unknown) => call(groups.POST, "alice", { url: "http://localhost/api/e2ee/groups", method: "POST", headers: { origin: "http://localhost" }, body: JSON.stringify(body) });
    expect((await post({ deviceId, serverId: S, groupId: stranded })).status).toBe(201);
    const { made } = await reopen(a, b);
    expect(made).toMatchObject({ joined: true, made: true });
    expect(openGroups()).toHaveLength(1);
    expect(row(made.groupId!).firstSeq).toBe(row(old).nextSeq);

    await say(a, "two");
    await read(b);
    await restart("alice", made.groupId!);
    const third = await reopen(a, b);
    expect(row(third.made.groupId!).firstSeq).toBe(row(made.groupId!).nextSeq);
    await say(b, "three");
    await read(a);
    expect(await texts(a)).toEqual(["one", "two", "three"]);
  });

  it("still replaces the name key when someone leaves the new group", async () => {
    const { a, b, c, old } = await serverWorld();
    // A few commits, so the old group's epoch is well past where the new one starts
    for (let i = 0; i < 5; i++) await a.commit(old);
    for (const engine of [b, c]) await read(engine);
    await a.names.createKey(S);
    await a.names.publishKey(old, S);
    await restart("alice", old);
    const { made } = await reopen(a, b, c);

    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== id("carol"));
    await a.applyRemovals(made.groupId!);
    expect(await a.names.rotateIfDue(made.groupId!, S)).toBe(true);
  });

  it("tells the members who were there, and not one who joined afterwards", async () => {
    const { old } = await serverWorld();
    await restart("alice", old);
    db.current.tables.member.rows.push({ id: "m4", userId: id("dave"), serverId: S, role: "GUEST", createdAt: new Date(Date.now() + 1000) });
    const groups = (who: Who) => call(serverGroupsRoute.GET, who, { url: `http://localhost/api/e2ee/servers/${S}/groups`, params: { serverId: S } });
    expect((await groups("carol")).data.restarted).toEqual([{ channelId: null, at: (row(old).restartedAt as Date).toISOString() }]);
    expect((await groups("dave")).data).toEqual({ groups: [] });
  });

  it("serves the closed group to nobody who was cut off before the restart, also after they join again", async () => {
    const { a, c, old } = await serverWorld();
    await say(a, "one");
    const carol = db.current.tables.member.rows.find((m) => m.userId === id("carol"))!;
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m !== carol);
    await restart("alice", old);
    db.current.tables.member.rows.push(carol);
    const { deviceId } = await c.whoami();
    expect(db.current.tables.e2eeGroupMember.rows.some((m) => m.groupId === old && m.deviceId === deviceId)).toBe(false);
    expect((await call(messageRoute.GET, "carol", { url: `http://localhost/api/e2ee/groups/${old}/messages`, params: { groupId: old } })).status).toBe(404);
  });
});

describe("a private channel's group, restarted", () => {
  async function channelWorld() {
    const [a, b, c] = [await device("alice"), await device("bob"), await device("carol")];
    const { groupId } = await a.createGroup(S, PRIVATE);
    await approve(a, groupId, id("bob"), id("carol"));
    await a.syncChannel(groupId, [id("bob"), id("carol")]);
    for (const engine of [b, c]) await engine.joinWelcomesNow();
    await a.send(groupId, bytes("before"));
    await b.receive(groupId);
    return { a, b, c, old: groupId };
  }
  const got = async (engine: E2eeEngine, groupId: string) => (await engine.receive(groupId)).map((m) => str(m.plaintext));

  it("is closed by the owner, and the new one works with the listed people added again; what a device holds stays", async () => {
    const { a, b, c, old } = await channelWorld();
    expect((await restart("bob", old)).status).toBe(403);
    expect((await restart("carol", old)).status).toBe(403);
    expect((await restart("alice", old)).status).toBe(200);
    expect(row(old)).toMatchObject({ channelId: null, closedChannelId: PRIVATE, closedAt: expect.any(Date) });

    await expect(a.send(old, bytes("into the closed one"))).rejects.toMatchObject({ status: 409 });
    await expect(a.commit(old)).rejects.toMatchObject({ status: 409 });

    const { groupId } = await a.createGroup(S, PRIVATE);
    await approve(a, groupId, id("bob"), id("carol"));
    await a.syncChannel(groupId, [id("bob"), id("carol")]);
    for (const engine of [b, c]) await engine.joinWelcomesNow();
    await a.send(groupId, bytes("after"));
    expect(await got(b, groupId)).toEqual(["after"]);
    expect(await got(c, groupId)).toEqual(["after"]);
    await c.send(groupId, bytes("back"));
    expect(await got(a, groupId)).toEqual(["back"]);

    // Bob had read it before the restart; Carol had not and can still fetch it from the closed group
    expect((await b.held(old)).map((m) => str(m.plaintext))).toEqual(["before"]);
    await c.readClosed(old);
    expect((await c.held(old)).map((m) => str(m.plaintext))).toEqual(["before"]);
  });

  it("stays closed to a person who is taken off the channel afterwards", async () => {
    const { old } = await channelWorld();
    await restart("alice", old);
    const messages = () => call(messageRoute.GET, "carol", { url: `http://localhost/api/e2ee/groups/${old}/messages`, params: { groupId: old } });
    expect((await messages()).status).toBe(200);
    db.current.tables.channelMember.rows = db.current.tables.channelMember.rows.filter((r) => !(r.channelId === PRIVATE && r.memberId === "m3"));
    expect((await messages()).status).toBe(404);
  });

  it("tells only the listed people and the owner", async () => {
    const { old } = await channelWorld();
    db.current.tables.channelMember.rows = db.current.tables.channelMember.rows.filter((r) => r.memberId === "m2");
    const heard: string[] = [];
    const off = MEMBERS.map((person) => subscribeUser(person, (event) => event.type === "e2ee.group.restarted" && heard.push(person)));
    await restart("alice", old);
    off.forEach((stop) => stop());
    expect(heard.sort()).toEqual([id("alice"), id("bob")].sort());
  });
});
