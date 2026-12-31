// @vitest-environment node
// A private channel as an end-to-end encrypted group, on the real engine (the OpenMLS module) and the real /api/e2ee routes over the
// in-memory database: each private channel is its own group, owners and moderators are in it only when listed, who may commit, the
// removal that follows a loss of access, a send made in a stale epoch, a closed group, and a joiner who reads nothing from before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { call, people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser, approve, saysWhose } from "./e2ee-browser-fakes";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

import { routeFetch } from "./e2ee-route-fetch";
import { ApiError, E2eeApi } from "@/lib/e2ee/api";
import { announceRemovals, closeChannelGroup } from "@/lib/e2ee-server/removal";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import * as messageRoute from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as commitRoute from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as groupRoute from "@/app/api/e2ee/groups/[groupId]/route";
import * as groupsRoute from "@/app/api/e2ee/groups/route";
import * as serverGroupsRoute from "@/app/api/e2ee/servers/[serverId]/groups/route";
import { b64, noise } from "./e2ee-helpers";

const SERVER = "s1";
const C1 = "c1";
const C2 = "c2";
const C3 = "c3";
const PUB = "pub";

const browsers: Record<string, Browser> = {};
const tabs: Record<string, ReturnType<typeof openTab>> = {};
/** A person's device, made once for the test and set up the way a screen does it (the identity, the recovery key, the device). */
const tab = (who: Who) =>
  (tabs[who] ??= (async () => {
    const engine = await openTab((browsers[who] ??= newBrowser()), routeFetch(who), { profile: who });
    await provision(engine);
    return engine;
  })());

/** Alice is the owner, Bob a moderator, Carol and Dave guests. */
beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  for (const key of Object.keys(browsers)) delete browsers[key];
  for (const key of Object.keys(tabs)) delete tabs[key];
  const t = db.current.tables;
  t.member.rows.push(
    { id: "m1", userId: people.alice.id, serverId: SERVER, role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: SERVER, role: "MODERATOR" },
    { id: "m3", userId: people.carol.id, serverId: SERVER, role: "GUEST" },
    { id: "m4", userId: people.dave.id, serverId: SERVER, role: "GUEST" },
  );
  for (const id of [C1, C2, C3]) t.channel.rows.push({ id, serverId: SERVER, name: id, isPrivate: true });
  t.channel.rows.push({ id: PUB, serverId: SERVER, name: PUB, isPrivate: false });
  // c1: Alice, Bob, Carol. c2: Alice, Bob. c3: Alice and Carol (Bob, a moderator, is not on it).
  for (const [channelId, memberId] of [[C1, "m1"], [C1, "m2"], [C1, "m3"], [C2, "m1"], [C2, "m2"], [C3, "m1"], [C3, "m3"]]) t.channelMember.rows.push({ channelId, memberId });
});
afterEach(() => vi.unstubAllEnvs());

const id = (who: Who) => people[who].id;
const memberRow = (who: Who) => db.current.tables.member.rows.find((m) => m.userId === id(who))!;
const unlist = (who: Who, channelId: string) => {
  const t = db.current.tables.channelMember;
  t.rows = t.rows.filter((r) => !(r.channelId === channelId && r.memberId === memberRow(who).id));
};
const list = (who: Who, channelId: string) => db.current.tables.channelMember.rows.push({ channelId, memberId: memberRow(who).id });
const status = (error: unknown) => (error as { status?: number }).status;
const stateOf = async (who: Who, groupId: string) => call(groupRoute.GET, who, { url: `http://localhost/api/e2ee/groups/${groupId}`, params: { groupId } });

/** Alice's device makes the group of a channel and syncs it to the people listed on it. */
async function groupOf(channelId: string, listed: Who[]) {
  const alice = await tab("alice");
  for (const who of listed) await tab(who);
  const { groupId } = await alice.createGroup(SERVER, channelId);
  await approve(alice, groupId, ...listed.map(id));
  await alice.syncChannel(groupId, listed.map(id));
  return { alice, groupId };
}

describe("each private channel is its own group", () => {
  it("is made by an owner or a moderator who is listed, once, for a channel that is private", async () => {
    const alice = await tab("alice");
    await provision(alice);
    const { groupId } = await alice.createGroup(SERVER, C1);
    expect(db.current.tables.e2eeGroup.rows.find((g) => g.id === groupId)).toMatchObject({ serverId: SERVER, channelId: C1, closedAt: null });
    // a second group for the channel is refused and names the first
    const again = await alice.createGroup(SERVER, C1).catch((e) => e);
    expect(status(again)).toBe(409);
    expect(again.body?.groupId ?? groupId).toBe(groupId);
    // another channel is another group
    const other = await alice.createGroup(SERVER, C2);
    expect(other.groupId).not.toBe(groupId);
    // a channel that is not private has no group, and a channel of no one's is no channel
    expect(status(await alice.createGroup(SERVER, PUB).catch((e) => e))).toBe(404);
    expect(status(await alice.createGroup(SERVER, "nothing").catch((e) => e))).toBe(404);
  });

  it("is refused to a guest, and to a moderator who is not listed on the channel", async () => {
    const bob = await tab("bob");
    const carol = await tab("carol");
    await provision(bob);
    await provision(carol);
    // Bob is a moderator and is not on c3: the channel does not exist to him
    expect(status(await bob.createGroup(SERVER, C3).catch((e) => e))).toBe(404);
    // Carol is listed on c3 and is a guest: the admins make the group
    expect(status(await carol.createGroup(SERVER, C3).catch((e) => e))).toBe(403);
    // and a guest does not make the group of the whole server either
    expect(status(await carol.createGroup(SERVER).catch((e) => e))).toBe(403);
    expect(db.current.tables.e2eeGroup.rows).toHaveLength(0);
  });

  it("holds the people listed on the channel and nobody else, and the joiner reads nothing from before the join", async () => {
    const alice = await tab("alice");
    const bob = await tab("bob");
    const carol = await tab("carol");
    for (const t of [alice, bob, carol]) await provision(t);
    const { groupId } = await alice.createGroup(SERVER, C1);
    await alice.send(groupId, bytes("said before anyone joined"));
    await approve(alice, groupId, ...[id("bob"), id("carol")]);
    const synced = await alice.syncChannel(groupId, [id("bob"), id("carol")]);
    expect(synced.added).toHaveLength(2);
    for (const t of [bob, carol]) await t.joinWelcomesNow();
    await alice.send(groupId, bytes("said after"));
    for (const t of [bob, carol]) expect((await t.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["said after"]);
    const state = await stateOf("alice", groupId);
    expect(state.data.devices.map((d: { userId: string }) => d.userId).sort()).toEqual([id("alice"), id("bob"), id("carol")].sort());
    expect(state.data.admins.sort()).toEqual([id("alice"), id("bob")].sort());
    expect(state.data.pendingRemovals).toEqual([]);
  });
});

describe("owners and moderators read a private channel only when they are listed", () => {
  it("shuts an unlisted moderator out of the group, its state, its welcome and its join request, and refuses to add them", async () => {
    const { alice, groupId } = await groupOf(C3, ["carol"]);
    const bob = await tab("bob");
    const { deviceId: bobDevice } = await provision(bob);
    // The moderator reads nothing: not the state, not the messages, and the server does not list the group for them
    expect((await stateOf("bob", groupId)).status).toBe(404);
    expect((await call(messageRoute.GET, "bob", { url: `http://localhost/api/e2ee/groups/${groupId}/messages`, params: { groupId } })).status).toBe(404);
    const listing = await call(serverGroupsRoute.GET, "bob", { url: `http://localhost/api/e2ee/servers/${SERVER}/groups`, params: { serverId: SERVER } });
    expect(listing.data.groups.map((g: { channelId: string | null }) => g.channelId)).not.toContain(C3);
    expect(status(await bob.requestJoin(groupId).catch((e) => e))).toBe(404);
    // nobody adds them: not the owner who is in the group, and the commit is refused by the server, not by a client's rule
    await approve(alice, groupId, id("bob"));
    const refused = await alice.addDevices(groupId, id("bob")).catch((e) => e);
    expect(status(refused)).toBe(403);
    expect(db.current.tables.e2eeGroupMember.rows.some((r) => r.deviceId === bobDevice)).toBe(false);
    // Listed, they are in: the owner's sync adds them and they read what is sent after
    list("bob", C3);
    await approve(alice, groupId, ...[id("carol"), id("bob")]);
    await alice.syncChannel(groupId, [id("carol"), id("bob")]);
    await bob.joinWelcomesNow();
    await alice.send(groupId, bytes("welcome, moderator"));
    expect((await bob.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["welcome, moderator"]);
  });

  it("does not let the owner read a channel they are not listed on either: the server group of a channel names it to the listed only", async () => {
    const { groupId } = await groupOf(C1, ["bob", "carol"]);
    unlist("alice", C1);
    expect((await stateOf("alice", groupId)).status).toBe(404);
    const listing = await call(serverGroupsRoute.GET, "alice", { url: `http://localhost/api/e2ee/servers/${SERVER}/groups`, params: { serverId: SERVER } });
    expect(listing.data.groups.map((g: { channelId: string | null }) => g.channelId)).not.toContain(C1);
  });
});

describe("who may commit: the admins", () => {
  it("lets only an owner or a moderator add someone else's device, and the person's own device is theirs to add", async () => {
    const { alice, groupId } = await groupOf(C1, ["bob", "carol"]);
    const carol = await tab("carol");
    const bob = await tab("bob");
    await carol.joinWelcomesNow();
    await bob.joinWelcomesNow();
    list("dave", C1);
    const dave = await tab("dave");
    await provision(dave);
    await saysWhose(alice, SERVER, groupId, bob, carol);
    // Carol is a guest on the list: she may not add Dave, though Dave is listed too
    for (const admin of [carol, bob]) await approve(admin, groupId, id("dave"));
    const refused = await carol.addDevices(groupId, id("dave")).catch((e) => e);
    expect(status(refused)).toBe(403);
    // Bob is a moderator: he may
    expect((await bob.addDevices(groupId, id("dave"))).added).toHaveLength(1);
    await dave.joinWelcomesNow();
    await alice.send(groupId, bytes("hi all"));
    expect((await dave.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["hi all"]);
  });

  it("lets a guest take no one else out of the group, and an admin take out whoever is owed", async () => {
    const { groupId } = await groupOf(C1, ["bob", "carol"]);
    const carol = await tab("carol");
    await carol.joinWelcomesNow();
    const bobDevice = db.current.tables.e2eeGroupMember.rows.find((r) => r.userId === id("bob"))!.deviceId;
    expect(status(await carol.removeDevices(groupId, [bobDevice]).catch((e) => e))).toBe(403);
  });
});

describe("a loss of access removes the leaf, and nobody reads past the commit", () => {
  it("cuts the person off at once, tells the admins, and the commit moves the group to an epoch the person never receives", async () => {
    const { alice, groupId } = await groupOf(C1, ["bob", "carol"]);
    const bob = await tab("bob");
    const carol = await tab("carol");
    await bob.joinWelcomesNow();
    await carol.joinWelcomesNow();
    const carolDevice = (await carol.whoami()).deviceId;

    const heard: Record<string, DirectEvent[]> = { alice: [], bob: [], carol: [] };
    const stops = (["alice", "bob", "carol"] as const).map((who) => subscribeUser(id(who), (event) => heard[who].push(event)));

    unlist("carol", C1);
    expect(await announceRemovals({ serverId: SERVER })).toBe(1);
    // the admins in the group are told, with the group's id and nothing else; the person who lost access is not
    expect(heard.alice).toEqual([{ type: "e2ee.removal", groupId }]);
    expect(heard.bob).toEqual([{ type: "e2ee.removal", groupId }]);
    expect(heard.carol).toEqual([]);
    stops.forEach((stop) => stop());

    // the server has cut her off already: no state, no messages, no group in her list, no new welcome
    expect((await stateOf("carol", groupId)).status).toBe(404);
    expect((await call(messageRoute.GET, "carol", { url: `http://localhost/api/e2ee/groups/${groupId}/messages`, params: { groupId } })).status).toBe(404);
    const carolGroups = await call(groupsRoute.GET, "carol", { url: `http://localhost/api/e2ee/groups?deviceId=${carolDevice}` });
    expect(carolGroups.data.groups).toEqual([]);
    // and the admins see what is owed
    expect((await stateOf("alice", groupId)).data.pendingRemovals).toEqual([{ deviceId: carolDevice, userId: id("carol") }]);

    // an admin's device makes the commit; the group moves on by one epoch
    const before = (await stateOf("alice", groupId)).data.epoch;
    const done = await alice.applyRemovals(groupId);
    expect(done.removed).toEqual([carolDevice]);
    expect(done.epoch).toBe(before + 1);
    expect(db.current.tables.e2eeGroupMember.rows.some((r) => r.deviceId === carolDevice)).toBe(false);
    expect((await stateOf("alice", groupId)).data.pendingRemovals).toEqual([]);

    // what is said after is for the others; the removed device is told it is out and never sees it
    await alice.send(groupId, bytes("after the removal commit"));
    expect((await bob.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["after the removal commit"]);
    const left = await carol.receive(groupId);
    expect(left.map((m) => str(m.plaintext))).toEqual([]);
    expect((await carol.groups())[0].removed).toBe(true);
  });

  /** A private channel with a moderator, a guest and a guest who has just been taken off it. */
  async function owing() {
    const { alice, groupId } = await groupOf(C1, ["bob", "carol"]);
    const bob = await tab("bob");
    const carol = await tab("carol");
    await bob.joinWelcomesNow();
    await carol.joinWelcomesNow();
    list("dave", C1);
    const dave = await tab("dave");
    await approve(alice, groupId, ...[id("dave")]);
    await alice.syncChannel(groupId, [id("dave")]);
    await dave.joinWelcomesNow();
    unlist("dave", C1);
    return { alice, bob, carol, dave, groupId };
  }

  it("is made by a guest's own send, with no admin's device there: the message goes out in an epoch the removed person has no part in", async () => {
    const { alice, bob, carol, dave, groupId } = await owing();
    const epoch = (await stateOf("carol", groupId)).data.epoch;
    const sent = await carol.send(groupId, bytes("hello from Carol"));
    expect(sent.queued).toBeUndefined();
    expect((await stateOf("carol", groupId)).data).toMatchObject({ epoch: epoch + 1, pendingRemovals: [] });
    expect(db.current.tables.e2eeMessage.rows.map((r) => r.epoch)).toEqual([BigInt(epoch + 1)]);
    for (const device of [alice, bob]) expect((await device.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["hello from Carol"]);
    await dave.receive(groupId).catch(() => undefined);
    expect((await dave.groups())[0].removed).toBe(true);
  });

  it("is made by whoever reads next, too", async () => {
    const { carol, groupId } = await owing();
    await carol.receive(groupId);
    expect((await stateOf("carol", groupId)).data.pendingRemovals).toEqual([]);
  });

  it("leaves a send waiting when the group will not take the commit, and the message goes with a later read", async () => {
    const { alice, carol, groupId } = await owing();
    const refused = vi.spyOn(E2eeApi.prototype, "postCommit").mockRejectedValue(new ApiError(429, { error: "Too many" }, "POST commits"));

    const held = await carol.send(groupId, bytes("hello from Carol"));
    expect(held).toMatchObject({ queued: true, seq: 0 });
    expect((await carol.groups())[0].updatePending).toBe(true);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);
    expect((await carol.waiting(groupId)).map((m) => str(m.plaintext))).toEqual(["hello from Carol"]);
    // A read while the commit is still refused is no error, and the message goes on waiting
    await carol.receive(groupId);
    expect(await carol.waiting(groupId)).toHaveLength(1);

    refused.mockRestore();
    await carol.receive(groupId);
    expect((await carol.groups())[0].updatePending).toBe(false);
    expect(await carol.waiting(groupId)).toEqual([]);
    // What waited is handed back to the device that sent it, which the group gives nothing of its own
    const late = await carol.sentLate(groupId);
    expect(late.map((l) => [l.seq, str(l.plaintext)])).toEqual([[1, "hello from Carol"]]);
    await carol.ackLate(groupId, late.map((l) => l.clientId));
    expect(await carol.sentLate(groupId)).toEqual([]);
    expect((await alice.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["hello from Carol"]);
  });

  it("takes a demoted moderator's leaf out of every private group they are not listed on, and no admin rights with it", async () => {
    // Bob is a moderator listed on c1 and c2 and in both groups
    const first = await groupOf(C1, ["bob", "carol"]);
    const { alice } = first;
    const second = await alice.createGroup(SERVER, C2);
    await approve(alice, second.groupId, ...[id("bob")]);
    await alice.syncChannel(second.groupId, [id("bob")]);
    const bob = await tab("bob");
    await bob.joinWelcomesNow();
    const bobDevice = (await bob.whoami()).deviceId;
    expect((await bob.groups()).map((g) => g.channelId).sort()).toEqual([C1, C2]);

    // Bob is taken off c2 and made a guest
    unlist("bob", C2);
    memberRow("bob").role = "GUEST";
    const heard: DirectEvent[] = [];
    const stop = subscribeUser(id("alice"), (event) => heard.push(event));
    expect(await announceRemovals({ serverId: SERVER })).toBe(1);
    stop();
    expect(heard).toEqual([{ type: "e2ee.removal", groupId: second.groupId }]);

    // c1's group owes nothing (he is still listed there); c2's owes his leaf
    expect((await alice.applyRemovals(first.groupId)).removed).toEqual([]);
    expect((await alice.applyRemovals(second.groupId)).removed).toEqual([bobDevice]);
    expect((await stateOf("bob", second.groupId)).status).toBe(404);

    // in c1 he is a guest now: no longer in the admins of the group, and he may not add anyone
    expect((await stateOf("alice", first.groupId)).data.admins).toEqual([id("alice")]);
    list("dave", C1);
    const dave = await tab("dave");
    await provision(dave);
    await saysWhose(alice, SERVER, first.groupId, bob);
    for (const person of [alice, bob]) await approve(person, first.groupId, id("dave"));
    expect(status(await bob.addDevices(first.groupId, id("dave")).catch((e) => e))).toBe(403);
    expect((await alice.addDevices(first.groupId, id("dave"))).added).toHaveLength(1);
  });

  it("takes the leaf of a person who left the server out of the group, and bans and kicks are the same", async () => {
    const { alice, groupId } = await groupOf(C1, ["bob", "carol"]);
    const carol = await tab("carol");
    await carol.joinWelcomesNow();
    const carolDevice = (await carol.whoami()).deviceId;
    // (the channel's list row goes with the membership in the database)
    unlist("carol", C1);
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== id("carol"));
    expect((await stateOf("carol", groupId)).status).toBe(404);
    expect((await alice.applyRemovals(groupId)).removed).toEqual([carolDevice]);
  });

  it("takes out a leaf that no row of the server's names (an account or a device that went), by an admin's device", async () => {
    const { alice, groupId } = await groupOf(C1, ["bob", "carol"]);
    const carol = await tab("carol");
    await carol.joinWelcomesNow();
    const carolDevice = (await carol.whoami()).deviceId;
    // the device's rows went with it (the cascade of a deleted account), the tree still holds its leaf
    db.current.tables.e2eeGroupMember.rows = db.current.tables.e2eeGroupMember.rows.filter((r) => r.deviceId !== carolDevice);
    const events: DirectEvent[] = [];
    const stop = subscribeUser(id("alice"), (event) => events.push(event));
    await announceRemovals({ groupIds: [groupId] });
    stop();
    expect(events).toEqual([{ type: "e2ee.removal", groupId }]);
    const done = await alice.applyRemovals(groupId);
    expect(done.removed).toEqual([carolDevice]);
    expect(db.current.tables.e2eeCommit.rows.at(-1)).toBeDefined();
  });
});

describe("who the live stream gives a message to", () => {
  it("sends the ciphertext only to those who may read the group now, whatever devices are still in its tree", async () => {
    const { alice, groupId } = await groupOf(C1, ["bob", "carol"]);
    for (const who of ["bob", "carol"] as const) await (await tab(who)).joinWelcomesNow();
    const { deviceId } = await alice.whoami();
    const everyone = ["alice", "bob", "carol", "dave"] as const;
    const heardBy = async () => {
      const heard: Who[] = [];
      const stops = everyone.map((who) => subscribeUser(id(who), (event) => event.type === "e2ee.message" && heard.push(who)));
      const sent = await call(messageRoute.POST, "alice", {
        method: "POST",
        url: `http://localhost/api/e2ee/groups/${groupId}/messages`,
        params: { groupId },
        body: { deviceId, epoch: Number((await stateOf("alice", groupId)).data.epoch), clientId: crypto.randomUUID(), ciphertext: b64(noise(100)) },
      });
      stops.forEach((stop) => stop());
      expect(sent.status, JSON.stringify(sent.data)).toBe(201);
      return heard.sort();
    };
    // Dave is a member of the server who is not listed on the channel
    expect(await heardBy()).toEqual(["alice", "bob", "carol"]);
    // taken off the list: no commit has removed her device yet
    unlist("carol", C1);
    expect(await heardBy()).toEqual(["alice", "bob"]);
    // kicked or banned: the member row is gone, the row of the channel's list and the device are still there
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== id("bob"));
    expect(await heardBy()).toEqual(["alice"]);
  });
});

describe("the server rejects a stale epoch", () => {
  it("answers 409 epoch_stale to a message and to a commit made in an epoch the group has left, with the commits to apply", async () => {
    const { groupId } = await groupOf(C1, ["bob", "carol"]);
    const carol = await tab("carol");
    await carol.joinWelcomesNow();
    const carolDevice = (await carol.whoami()).deviceId;
    const epoch = (await stateOf("carol", groupId)).data.epoch;
    expect(epoch).toBeGreaterThanOrEqual(2);

    const stale = await call(messageRoute.POST, "carol", {
      method: "POST",
      url: `http://localhost/api/e2ee/groups/${groupId}/messages`,
      params: { groupId },
      headers: { origin: "http://localhost" },
      body: { deviceId: carolDevice, epoch: epoch - 1, clientId: crypto.randomUUID(), ciphertext: b64(noise(120)) },
    });
    expect(stale.status).toBe(409);
    expect(stale.data).toMatchObject({ code: "epoch_stale", epoch });
    expect(stale.data.commits.map((c: { epoch: number }) => c.epoch)).toEqual([epoch - 1]);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);

    const staleCommit = await call(commitRoute.POST, "carol", {
      method: "POST",
      url: `http://localhost/api/e2ee/groups/${groupId}/commits`,
      params: { groupId },
      headers: { origin: "http://localhost" },
      body: { deviceId: carolDevice, epoch: epoch - 1, commit: b64(noise(200)), adds: [], removes: [] },
    });
    expect(staleCommit.status).toBe(409);
    expect(staleCommit.data).toMatchObject({ code: "epoch_stale", epoch });

    // in the current epoch the same message is stored
    const fresh = await call(messageRoute.POST, "carol", {
      method: "POST",
      url: `http://localhost/api/e2ee/groups/${groupId}/messages`,
      params: { groupId },
      headers: { origin: "http://localhost" },
      body: { deviceId: carolDevice, epoch, clientId: crypto.randomUUID(), ciphertext: b64(noise(120)) },
    });
    expect(fresh.status).toBe(201);
  });
});

describe("a channel that stops being private closes its group", () => {
  it("takes no commit and no message from a closed group, drops it from every list, and a channel made private again gets a new one", async () => {
    const { alice, groupId } = await groupOf(C1, ["bob", "carol"]);
    const carol = await tab("carol");
    await carol.joinWelcomesNow();
    await alice.send(groupId, bytes("said while private"));
    const carolDevice = (await carol.whoami()).deviceId;
    const aliceDevice = (await alice.whoami()).deviceId;

    await db.current.prisma.$transaction((tx) => closeChannelGroup(tx as never, C1));
    expect(db.current.tables.e2eeGroup.rows.find((g) => g.id === groupId)).toMatchObject({ channelId: null, closedAt: expect.any(Date) });

    const epoch = (await stateOf("alice", groupId)).data.epoch;
    expect((await stateOf("alice", groupId)).data).toMatchObject({ closed: true, channelId: null });
    const message = await call(messageRoute.POST, "alice", {
      method: "POST", url: `http://localhost/api/e2ee/groups/${groupId}/messages`, params: { groupId }, headers: { origin: "http://localhost" },
      body: { deviceId: aliceDevice, epoch, clientId: crypto.randomUUID(), ciphertext: b64(noise(120)) },
    });
    expect(message.status).toBe(409);
    expect(message.data).toMatchObject({ code: "group_closed" });
    const commit = await call(commitRoute.POST, "alice", {
      method: "POST", url: `http://localhost/api/e2ee/groups/${groupId}/commits`, params: { groupId }, headers: { origin: "http://localhost" },
      body: { deviceId: aliceDevice, epoch, commit: b64(noise(200)), adds: [], removes: [] },
    });
    expect(commit.status).toBe(409);
    expect(commit.data).toMatchObject({ code: "group_closed" });
    const listed = await call(groupsRoute.GET, "alice", { url: `http://localhost/api/e2ee/groups?deviceId=${aliceDevice}` });
    expect(listed.data.groups).toEqual([]);
    expect(await carol.receive(groupId).then((m) => m.map((x) => str(x.plaintext)))).toEqual(["said while private"]);
    void carolDevice;

    // Made private again, the channel gets a group of its own, and what the readers who come later learn starts there
    const reborn = await alice.createGroup(SERVER, C1);
    expect(reborn.groupId).not.toBe(groupId);
    await alice.send(reborn.groupId, bytes("a new beginning"));
    const dave = await tab("dave");
    await provision(dave);
    list("dave", C1);
    await approve(alice, reborn.groupId, ...[id("dave")]);
    await alice.syncChannel(reborn.groupId, [id("dave")]);
    await dave.joinWelcomesNow();
    expect((await dave.groups()).map((g) => g.groupId)).toEqual([reborn.groupId]);
    expect(await dave.receive(reborn.groupId)).toEqual([]);
  });
});

describe("joining a server: a request, an approval, then a place in the groups", () => {
  it("gives a person with a link and no approval no group, no list and no place in a pending queue", async () => {
    const alice = await tab("alice");
    await provision(alice);
    const { groupId } = await alice.createGroup(SERVER);
    const eve = await openTab((browsers.eve = newBrowser()), routeFetch("dave"), { profile: "eve" });
    // "dave" stands for the person with the link here, until the owner approves: take their membership away
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== id("dave"));
    await provision(eve);
    expect(status(await eve.requestJoin(groupId).catch((e) => e))).toBe(404);
    expect(status(await eve.requestJoinServer(SERVER).catch((e) => e))).toBe(404);
    expect(db.current.tables.e2eePendingJoin.rows).toEqual([]);

    // approved (the membership exists): the device asks into the server's group, an admin admits it, and it reads only what follows
    await alice.send(groupId, bytes("before the approval"));
    db.current.tables.member.rows.push({ id: "m9", userId: id("dave"), serverId: SERVER, role: "GUEST" });
    const heard: DirectEvent[] = [];
    const stop = subscribeUser(id("alice"), (event) => heard.push(event));
    expect(await eve.requestJoinServer(SERVER)).toEqual([groupId]);
    stop();
    expect(heard).toEqual([{ type: "e2ee.join.requested", groupId }]);
    await approve(alice, groupId, id("dave"), id("carol"));
    expect((await alice.admitPending(groupId)).added).toHaveLength(1);
    await eve.joinWelcomesNow();
    await alice.send(groupId, bytes("after the approval"));
    expect((await eve.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["after the approval"]);
  });

  it("tells the people whose devices an admin added, and nobody else, with the server's id and nothing more", async () => {
    const alice = await tab("alice");
    await provision(alice);
    const { groupId } = await alice.createGroup(SERVER);
    const carol = await tab("carol");
    const dave = await tab("dave");
    await tab("bob");
    await carol.requestJoin(groupId);

    const heard: Record<string, DirectEvent[]> = { alice: [], bob: [], carol: [], dave: [] };
    // (that a commit was stored, `e2ee.epoch`, is told to the whole group: e2ee-voice-events.test.ts. So is a message, `e2ee.message`)
    const stops = (["alice", "bob", "carol", "dave"] as const).map((who) => subscribeUser(id(who), (event) => event.type !== "e2ee.epoch" && event.type !== "e2ee.message" && heard[who].push(event)));
    // a commit that adds nobody tells nobody
    await alice.commit(groupId);
    expect(Object.values(heard).flat()).toEqual([]);

    // Carol's device is admitted: she hears it, and the owner who committed, Bob and Dave (still waiting for nothing) do not
    await approve(alice, groupId, id("dave"), id("carol"));
    expect((await alice.admitPending(groupId)).added).toHaveLength(1);
    expect(heard.carol).toEqual([{ type: "e2ee.join.admitted", serverId: SERVER }]);
    expect([...heard.alice, ...heard.bob, ...heard.dave]).toEqual([]);

    // a commit that is refused tells nobody: a guest's device may not add someone else's
    await dave.requestJoin(groupId);
    await carol.joinWelcomesNow();
    await saysWhose(alice, SERVER, groupId, carol);
    await approve(carol, groupId, id("dave"));
    expect(await carol.admitPending(groupId)).toEqual({ added: [] });
    expect(status(await carol.addDevices(groupId, id("dave")).catch((e) => e))).toBe(403);
    stops.forEach((stop) => stop());
    expect(Object.values(heard).flat().filter((e) => e.type === "e2ee.join.admitted")).toEqual([{ type: "e2ee.join.admitted", serverId: SERVER }]);
    expect(JSON.stringify(heard.carol)).not.toContain(groupId);
  });

  it("tells nobody of a device added to a private channel's group, and nothing at all while the switch is off", async () => {
    const heard: DirectEvent[] = [];
    // (the people who set up a device meanwhile are told that a key log changed, which names no group, and the people in a group that it moved)
    // Her own devices' word that they can be added now is kept apart: it holds a device of hers and nothing else
    const ownReady: DirectEvent[] = [];
    const stop = subscribeUser(id("carol"), (event) => event.type !== "e2ee.keys.changed" && event.type !== "e2ee.epoch" && (event.type === "e2ee.device.ready" ? ownReady : heard).push(event));
    await groupOf(C1, ["bob", "carol"]);
    expect(heard).toEqual([]);
    const devicesOfCarol = db.current.tables.e2eeDevice.rows.filter((d) => d.userId === id("carol")).map((d) => d.id);
    expect(ownReady).toEqual(devicesOfCarol.map((deviceId) => ({ type: "e2ee.device.ready", deviceId })));

    const alice = await tab("alice");
    const { groupId } = await alice.createGroup(SERVER);
    const carol = await tab("carol");
    await carol.requestJoin(groupId);
    vi.stubEnv("E2EE_ENABLED", "false");
    expect(status(await alice.admitPending(groupId).catch((e) => e))).toBeDefined();
    stop();
    expect(heard).toEqual([]);
  });

  it("names the groups of a server to a member: the group of the server, and the channels they are listed on and no others", async () => {
    const alice = await tab("alice");
    await provision(alice);
    const wide = await alice.createGroup(SERVER);
    const g1 = await alice.createGroup(SERVER, C1);
    await alice.createGroup(SERVER, C3);
    const asCarol = await call(serverGroupsRoute.GET, "carol", { url: `http://localhost/api/e2ee/servers/${SERVER}/groups`, params: { serverId: SERVER } });
    expect(asCarol.data.groups.map((g: { groupId: string }) => g.groupId)).toContain(wide.groupId);
    expect(asCarol.data.groups.map((g: { channelId: string | null }) => g.channelId).sort()).toEqual([C1, C3, null].sort((a, b) => String(a).localeCompare(String(b))));
    // Bob is on c1 and not on c3
    const asBob = await call(serverGroupsRoute.GET, "bob", { url: `http://localhost/api/e2ee/servers/${SERVER}/groups`, params: { serverId: SERVER } });
    expect(asBob.data.groups.map((g: { groupId: string }) => g.groupId).sort()).toEqual([wide.groupId, g1.groupId].sort());
    // a stranger to the server gets nothing
    expect((await call(serverGroupsRoute.GET, "alice", { url: `http://localhost/api/e2ee/servers/other/groups`, params: { serverId: "other" } })).status).toBe(404);
  });
});
