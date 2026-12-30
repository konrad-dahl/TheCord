// @vitest-environment node
// Who may change a group (lib/e2ee/changes.ts): the engine on the real /api/e2ee routes (only the session faked, the in-memory
// database of the route tests) against a hostile member. The hostile commits are made by the member's own device state with the
// module's test build, and posted as a browser would post them, saying to the server whatever the attack needs it to hear: the
// server cannot read a commit, so every one of them is stored. A guest may commit hardly anything in a server's group, so for the
// length of such a post the server takes its maker for a moderator: the devices judge the commit for themselves all the same.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { noise, people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, WASM_DIR, type Browser, openApproved, letIn, saysWhose } from "./e2ee-browser-fakes";
import { E2eeApi } from "@/lib/e2ee/api";
import { fromB64u, putFrames, readFrames, text, toB64u, utf8 } from "@/lib/e2ee/bytes";
import type { E2eeEngine } from "@/lib/e2ee/engine";
import { Vault } from "@/lib/e2ee/vault";
import type { Mls } from "@/lib/e2ee/wasm/pkg/mls";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

import { routeFetch } from "./e2ee-route-fetch";

/** The module's test build: the shipped one, with what only a hostile member does. */
type HostileMls = Mls & { commit_renamed(groupId: Uint8Array, identity: Uint8Array): Uint8Array };
let Hostile: new (state?: Uint8Array | null) => HostileMls;
beforeAll(async () => {
  const build = (await import("../lib/e2ee/wasm/vectors-pkg/vectors.js")) as unknown as { initSync(o: { module: BufferSource }): unknown; Mls: typeof Hostile };
  build.initSync({ module: readFileSync(path.join(WASM_DIR, "vectors-pkg/vectors_bg.wasm")) });
  Hostile = build.Mls;
});

interface Person {
  who: Who;
  browser: Browser;
  engine: E2eeEngine;
  deviceId: string;
}
let alice: Person;
let bob: Person;
let carol: Person;
let groupId: string;

const member = (who: Who) => db.current.tables.member.rows.find((m) => m.userId === people[who].id)!;

async function person(who: Who): Promise<Person> {
  const browser = newBrowser();
  const engine = await openTab(browser, routeFetch(who), { profile: who });
  const { deviceId } = await provision(engine);
  return { who, browser, engine, deviceId };
}

// Each test sets up several real devices first, which takes seconds on a loaded machine
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

beforeEach(async () => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push(
    { id: "m1", userId: people.alice.id, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: "s1", role: "GUEST" },
    { id: "m3", userId: people.carol.id, serverId: "s1", role: "GUEST" },
    { id: "m4", userId: people.dave.id, serverId: "s1", role: "GUEST" },
  );
  alice = await person("alice");
  bob = await person("bob");
  carol = await person("carol");
  groupId = (await alice.engine.createGroup("s1")).groupId;
  await letIn(alice.engine, groupId, people.bob.id);
  await letIn(alice.engine, groupId, people.carol.id);
  await bob.engine.joinWelcomesNow();
  await carol.engine.joinWelcomesNow();
  await saysWhose(alice.engine, "s1", groupId, bob.engine, carol.engine);
});
afterEach(() => vi.unstubAllEnvs());

/** The module of a person's device, as its sealed state holds it: what a hostile client works with. */
async function moduleOf(p: Person): Promise<HostileMls> {
  const sealed = (await p.browser.store.read(p.who))!;
  const [, state] = readFrames(await new Vault(p.browser.keys).open(p.who, sealed));
  return new Hostile(state);
}

const gid = () => utf8(groupId);
/**
 * Runs `work` while the server takes this person for a moderator: what stands for a server that works with them, and for the
 * commits of a member that are stored from before only the admins committed.
 */
async function letThrough<T>(who: Who, work: () => Promise<T>): Promise<T> {
  const row = member(who);
  const role = row.role;
  if (role === "GUEST") row.role = "MODERATOR";
  try {
    return await work();
  } finally {
    row.role = role;
  }
}

/** Posts a commit as `from`'s browser, telling the server only what `said` says. */
async function post(from: Person, mls: HostileMls, commit: Uint8Array, said: { adds?: string[]; removes?: string[]; welcome?: Uint8Array } = {}) {
  const result = await letThrough(from.who, () =>
    new E2eeApi(routeFetch(from.who)).postCommit(groupId, {
      deviceId: from.deviceId,
      epoch: Number(mls.epoch(gid())),
      commit: toB64u(commit),
      adds: (said.adds ?? []).map((deviceId) => ({ deviceId })),
      removes: said.removes ?? [],
      ...(said.welcome ? { welcome: toB64u(said.welcome) } : {}),
    }),
  );
  expect(result.ok, "the server stores what it cannot read").toBe(true);
}

/** A key package of a device of `of`'s person that no commit has used. */
async function keyPackage(by: Person, of: Person): Promise<Uint8Array> {
  const claimed = await new E2eeApi(routeFetch(by.who)).claim(people[of.who].id, [of.deviceId]);
  return fromB64u(claimed.devices[0].keyPackage);
}

const standing = async (p: Person) => {
  const g = (await p.engine.groups()).find((x) => x.groupId === groupId)!;
  return { epoch: g.epoch, devices: [...g.devices].sort(), removed: g.removed };
};

/** `p` reads the group and refuses what is next, for the reason given, and stands where it stood; asked again it says the same. */
async function refuses(p: Person, reason: RegExp) {
  const before = await standing(p);
  for (let i = 0; i < 2; i++) {
    await expect(p.engine.receive(groupId)).rejects.toMatchObject({ name: "RefusedChangeError", message: expect.stringMatching(reason) });
    expect(await standing(p)).toEqual(before);
  }
}

describe("a change from somebody who may not make it", () => {
  it("is refused when a guest takes the owner's device out and tells the server nothing", async () => {
    const mls = await moduleOf(bob);
    const [commit] = readFrames(mls.remove_members(gid(), putFrames([utf8(alice.deviceId)])));
    await post(bob, mls, commit);
    await refuses(carol, /removes a device the server was not told/);
    await refuses(alice, /removes a device the server was not told/);
  });

  it("is refused when a guest adds somebody else's device and tells the server nothing", async () => {
    const dave = await person("dave");
    const mls = await moduleOf(bob);
    const [commit] = readFrames(mls.add_members(gid(), putFrames([await keyPackage(bob, dave)])));
    await post(bob, mls, commit);
    await refuses(carol, /may not add that device/);
    await refuses(alice, /may not add that device/);
  });

  it("is refused even where the server lists the addition as one it was told of", async () => {
    const dave = await person("dave");
    const mls = await moduleOf(bob);
    const [commit, welcome] = readFrames(mls.add_members(gid(), putFrames([await keyPackage(bob, dave)])));
    await post(bob, mls, commit, { adds: [dave.deviceId], welcome });
    await refuses(carol, /may not add that device/);
  });

  it("is not merged when it comes as a message", async () => {
    const mls = await moduleOf(bob);
    const [commit] = readFrames(mls.remove_members(gid(), putFrames([utf8(alice.deviceId)])));
    const api = new E2eeApi(routeFetch("bob"));
    expect((await api.postMessage(groupId, { deviceId: bob.deviceId, epoch: Number(mls.epoch(gid())), clientId: randomUUID(), ciphertext: toB64u(commit) })).ok).toBe(true);
    const before = await standing(carol);
    const read = await carol.engine.receive(groupId);
    expect(read.map((m) => m.plaintext)).toEqual([null]);
    expect(await standing(carol)).toEqual(before);
  });
});

describe("a change that lies", () => {
  it("is refused when it adds a key of its own under another device's name, whoever adds it", async () => {
    const forger = new Hostile();
    forger.init_identity(utf8(carol.deviceId));
    const forged = readFrames(forger.key_packages(1, false))[1];
    const mls = await moduleOf(alice);
    const [commit] = readFrames(mls.add_members(gid(), putFrames([forged])));
    await post(alice, mls, commit);
    await refuses(carol, /not the one it says/);
    await refuses(bob, /not the one it says/);
  });

  it("is refused when its maker renames its own leaf to the owner's device", async () => {
    const mls = await moduleOf(bob);
    const [commit] = readFrames(mls.commit_renamed(gid(), utf8(alice.deviceId)));
    const reader = await moduleOf(carol);
    expect(() => reader.process(gid(), commit)).toThrow(/renames the device that made it/);
    await post(bob, mls, commit);
    await refuses(carol, /cannot be read/);
    await refuses(alice, /cannot be read/);
  });

  it("is refused when the owner removes a device and the server is not told", async () => {
    const mls = await moduleOf(alice);
    const [commit] = readFrames(mls.remove_members(gid(), putFrames([utf8(bob.deviceId)])));
    await post(alice, mls, commit);
    await refuses(carol, /removes a device the server was not told/);
  });

  it("is refused when the owner adds a device and the server is not told", async () => {
    const dave = await person("dave");
    const mls = await moduleOf(alice);
    const [commit] = readFrames(mls.add_members(gid(), putFrames([await keyPackage(alice, dave)])));
    await post(alice, mls, commit);
    await refuses(carol, /adds a device the server was not told/);
  });
});

describe("a change that is followed by another", () => {
  it("is still refused when its maker is a guest who may not add that device", async () => {
    const dave = await person("dave");
    const mls = await moduleOf(bob);
    const [commit] = readFrames(mls.add_members(gid(), putFrames([await keyPackage(bob, dave)])));
    await post(bob, mls, commit);
    mls.merge_pending(gid());
    const [next] = readFrames(mls.commit(gid()));
    await post(bob, mls, next);
    await refuses(carol, /may not add that device/);
  });

  // This device cannot tell it from a device that was added and has gone since; either way the server does not list it
  it("takes an owner's unlisted addition in once the group has gone on, and sends nothing to it until an admin's device has taken it out", async () => {
    const dave = await person("dave");
    const mls = await moduleOf(alice);
    const [commit] = readFrames(mls.add_members(gid(), putFrames([await keyPackage(alice, dave)])));
    await post(alice, mls, commit);
    mls.merge_pending(gid());
    const [next] = readFrames(mls.commit(gid()));
    await post(alice, mls, next);
    // Reading takes the addition in (no refusal). The leaf is owed a removal that a guest's commit cannot name, so the message waits
    const before = (await standing(carol)).epoch;
    await carol.engine.receive(groupId);
    expect((await standing(carol)).epoch).toBe(before + 2);
    expect((await standing(carol)).devices).toContain(dave.deviceId);
    const stored = db.current.tables.e2eeMessage.rows.length;
    expect(await carol.engine.send(groupId, bytes("not for dave"))).toMatchObject({ queued: true });
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(stored);
    // A moderator's device makes the removal in an epoch of its own, and what waited goes into the one after. (The owner's device
    // did not merge what was posted in its name here, so it is not the one to read on)
    member("bob").role = "MODERATOR";
    await bob.engine.receive(groupId);
    await carol.engine.receive(groupId);
    expect((await standing(carol)).epoch).toBe(before + 3);
    expect((await standing(carol)).devices).not.toContain(dave.deviceId);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(stored + 1);
  });
});

describe("random bytes as a commit", () => {
  it("are refused, and nothing moves", async () => {
    const mls = await moduleOf(bob);
    await post(bob, mls, new Uint8Array(noise(600)));
    await refuses(carol, /cannot be read/);
    await refuses(alice, /cannot be read/);
  });

  it("that start like a real commit are refused too", async () => {
    const mls = await moduleOf(bob);
    const [commit] = readFrames(mls.commit(gid()));
    const bent = commit.slice();
    bent[bent.length - 1] ^= 1;
    await post(bob, mls, bent);
    await refuses(carol, /cannot be read/);
  });
});

describe("what a refusal leaves", () => {
  it("keeps what came before it, and does not keep a message the caller was told failed", async () => {
    await alice.engine.send(groupId, bytes("sent before the attack"));
    const stored = db.current.tables.e2eeMessage.rows.length;
    await bob.engine.receive(groupId);
    const mls = await moduleOf(bob);
    await post(bob, mls, new Uint8Array(noise(600)));
    await expect(carol.engine.receive(groupId)).rejects.toMatchObject({ name: "RefusedChangeError" });
    expect((await carol.engine.held(groupId)).map((m) => str(m.plaintext))).toEqual(["sent before the attack"]);
    await expect(carol.engine.send(groupId, bytes("never goes"))).rejects.toMatchObject({ name: "RefusedChangeError" });
    expect(await carol.engine.waiting(groupId)).toEqual([]);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(stored);
  });

  it("lets the server's page open and read, and says the change was refused from the read", async () => {
    await openApproved(alice.engine, "s1", [people.alice.id, people.bob.id, people.carol.id]);
    await alice.engine.channels.send("s1", "c1", { text: "before" });
    await carol.engine.channels.open("s1");
    await carol.engine.channels.receive("s1");
    const mls = await moduleOf(bob);
    await post(bob, mls, new Uint8Array(noise(600)));
    await expect(carol.engine.channels.open("s1")).resolves.toMatchObject({ joined: true });
    await expect(carol.engine.channels.receive("s1")).rejects.toMatchObject({ name: "RefusedChangeError" });
    expect((await carol.engine.channels.messages("s1", "c1")).map((m) => m.text)).toEqual(["before"]);
  });

  it("stages a commit without moving the module's state, until it is merged", async () => {
    const committer = await moduleOf(alice);
    const reader = await moduleOf(carol);
    const [commit] = readFrames(committer.remove_members(gid(), putFrames([utf8(bob.deviceId)])));
    const before = reader.export_state();
    const members = () => readFrames(reader.members(gid())).map(text).sort();
    const tree = members();
    const answer = reader.process(gid(), commit);
    expect(answer[0]).toBe(1);
    const [by, added, removed] = readFrames(answer.subarray(1)).map((list) => readFrames(list));
    expect(text(by[0])).toBe(alice.deviceId);
    expect(by[1]).toHaveLength(32);
    expect(added).toEqual([]);
    expect(text(removed[0])).toBe(bob.deviceId);
    expect(removed).toHaveLength(2);
    expect(reader.export_state()).toEqual(before);
    reader.discard_staged();
    expect(reader.export_state()).toEqual(before);
    expect(members()).toEqual(tree);
    expect(() => reader.merge_staged()).toThrow(/no change is staged/);
    // The same commit reads again, and then it is applied
    reader.process(gid(), commit);
    reader.merge_staged();
    expect(members()).toEqual(tree.filter((id) => id !== bob.deviceId));
  });
});

describe("a device that was taken out of the group and is let in again", () => {
  const read = async (p: Person) => (await p.engine.receive(groupId)).map((m) => str(m.plaintext));

  it.each([
    ["had heard that it was out", true],
    ["never heard that it was out", false],
  ])("joins from the new welcome when it %s", async (_, heard) => {
    await alice.engine.send(groupId, bytes("before"));
    await carol.engine.receive(groupId);
    await alice.engine.removeDevices(groupId, [carol.deviceId]);
    if (heard) {
      await carol.engine.receive(groupId);
      expect((await standing(carol)).removed).toBe(true);
    }
    await alice.engine.send(groupId, bytes("while she was out"));
    await letIn(alice.engine, groupId, people.carol.id);
    await carol.engine.joinWelcomesNow();
    await alice.engine.send(groupId, bytes("after"));
    expect(await read(carol)).toEqual(["before", "after"]);
    expect(await standing(carol)).toEqual(await standing(alice));
    await carol.engine.send(groupId, bytes("back"));
    expect(await read(alice)).toContain("back");
  });
});

describe("honest changes, read by a device that was away", () => {
  const accepts = async (p: Person, epochOf: Person) => {
    await p.engine.receive(groupId);
    expect(await standing(p)).toEqual(await standing(epochOf));
  };

  it("renewing keys", async () => {
    await letThrough("bob", () => bob.engine.commit(groupId));
    await accepts(carol, bob);
  });

  it("a person added and removed again while it was away", async () => {
    const dave = await person("dave");
    await letIn(alice.engine, groupId, people.dave.id);
    await alice.engine.removeDevices(groupId, [dave.deviceId]);
    await accepts(carol, alice);
  });

  it("a moderator's addition, read after the moderator stopped being one", async () => {
    member("bob").role = "MODERATOR";
    // Carol's device sends once, and so has seen who the moderators are
    await carol.engine.send(groupId, bytes("morning"));
    const dave = await person("dave");
    await letIn(bob.engine, groupId, people.dave.id);
    member("bob").role = "GUEST";
    await accepts(carol, bob);
    expect((await standing(carol)).devices).toContain(dave.deviceId);
  });

  const leaves = (who: Who) => {
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== people[who].id);
  };

  it("a moderator's addition, read after the moderator was demoted and the group went on, by a device that never saw them as one", async () => {
    member("bob").role = "MODERATOR";
    const dave = await person("dave");
    await letIn(bob.engine, groupId, people.dave.id);
    member("bob").role = "GUEST";
    await letThrough("bob", () => bob.engine.commit(groupId));
    await accepts(carol, bob);
    expect((await standing(carol)).devices).toContain(dave.deviceId);
  });

  it("a guest's second device, added before the guest left the server", async () => {
    const second = await secondDevice();
    await letThrough("bob", () => bob.engine.addDevices(groupId, people.bob.id));
    leaves("bob");
    await alice.engine.applyRemovals(groupId);
    await accepts(carol, alice);
    expect((await standing(carol)).devices).not.toContain(second.deviceId);
  });

  it("the second device of somebody who joined and left again, none of whose devices it ever saw", async () => {
    const dave = await person("dave");
    await letIn(alice.engine, groupId, people.dave.id);
    await dave.engine.joinWelcomesNow();
    await saysWhose(alice.engine, "s1", groupId, dave.engine);
    const second = await secondDevice("dave", dave);
    await letThrough("dave", () => dave.engine.addDevices(groupId, people.dave.id));
    leaves("dave");
    await alice.engine.applyRemovals(groupId);
    await accepts(carol, alice);
    expect((await standing(carol)).devices).not.toContain(second.deviceId);
  });

  it("a guest's removal of somebody who left the server", async () => {
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== people.carol.id);
    await bob.engine.send(groupId, bytes("she has gone"));
    await accepts(alice, bob);
    expect((await standing(alice)).devices).not.toContain(carol.deviceId);
  });

  /** A second device of a person's (Bob's when none is named), certified by the first. */
  async function secondDevice(who: Who = "bob", first: Person = bob) {
    const browser = newBrowser();
    const engine = await openTab(browser, routeFetch(who), { profile: who });
    expect((await engine.open()).state).toBe("enrol");
    const asked = await engine.requestEnrolment();
    await first.engine.approveEnrolment(asked.code);
    const { deviceId } = await engine.completeEnrolment();
    await engine.open();
    return { engine, deviceId };
  }

  it("a guest's own second device", async () => {
    const second = await secondDevice();
    await letThrough("bob", () => bob.engine.addDevices(groupId, people.bob.id));
    await accepts(carol, bob);
    expect((await standing(carol)).devices).toContain(second.deviceId);
  });

  it("a member's new device, added by the owner and revoked at once, with what was written in between", async () => {
    const second = await secondDevice();
    await alice.engine.addDevices(groupId, people.bob.id);
    await alice.engine.send(groupId, bytes("while it was there"));
    await bob.engine.receive(groupId);
    // Bob is a guest: the commit that takes it out is an admin's to make, and none has made it
    expect(await bob.engine.revokeDevice(second.deviceId)).toEqual({ pending: 1 });
    const read = await carol.engine.receive(groupId);
    expect(read.map((m) => str(m.plaintext))).toEqual(["while it was there"]);
    expect((await standing(carol)).devices).toContain(second.deviceId);
    // Nothing is sent in front of the revoked device by one that never looked at it: it waits for the owner's commit, and goes then
    expect(await carol.engine.send(groupId, bytes("not for the revoked one"))).toMatchObject({ queued: true });
    await alice.engine.send(groupId, bytes("and on"));
    expect((await standing(alice)).devices).not.toContain(second.deviceId);
    expect((await carol.engine.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["while it was there", "and on"]);
    expect((await alice.engine.receive(groupId)).map((m) => str(m.plaintext))).toContain("not for the revoked one");
    await accepts(bob, alice);
  });

  it("the same for somebody whom it never saw in the group before", async () => {
    const dave = await person("dave");
    await letIn(alice.engine, groupId, people.dave.id);
    const second = await secondDevice("dave", dave);
    await alice.engine.addDevices(groupId, people.dave.id);
    await dave.engine.joinWelcomesNow();
    expect(await dave.engine.revokeDevice(second.deviceId)).toEqual({ pending: 1 });
    await carol.engine.receive(groupId);
    expect((await standing(carol)).devices).toEqual(expect.arrayContaining([dave.deviceId, second.deviceId]));
  });

  it("but not a member's device that is on their list still, when the server was not told of it", async () => {
    const second = await secondDevice();
    const mls = await moduleOf(alice);
    const claimed = await new E2eeApi(routeFetch("alice")).claim(people.bob.id, [second.deviceId]);
    const [commit] = readFrames(mls.add_members(gid(), putFrames([fromB64u(claimed.devices[0].keyPackage)])));
    await post(alice, mls, commit);
    await refuses(carol, /adds a device the server was not told/);
  });

  it("a device that was revoked before anything took it out of the group", async () => {
    const second = await secondDevice();
    await letThrough("bob", () => bob.engine.addDevices(groupId, people.bob.id));
    // Off the signed list and gone from the server, with the commit that takes it out still to be made
    const api = new E2eeApi(routeFetch("bob"));
    vi.spyOn(bob.engine, "removeDevices").mockRejectedValueOnce(new Error("offline"));
    await bob.engine.revokeDevice(second.deviceId);
    expect((await api.group(groupId)).devices.map((d) => d.deviceId)).not.toContain(second.deviceId);
    // Carol takes the addition in; the server has no row left to name, so the removal is an admin's to make
    await carol.engine.receive(groupId);
    expect((await standing(carol)).devices).toContain(second.deviceId);
    await alice.engine.receive(groupId);
    await accepts(carol, alice);
    expect((await standing(carol)).devices).not.toContain(second.deviceId);
    await accepts(bob, carol);
  });
});
