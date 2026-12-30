// @vitest-environment node
// Who gets into a server's encrypted group (lib/e2ee/admission.ts, people.ts): the engine on the real /api/e2ee routes, against a
// server that names people nobody approved. The hostile server is the in-memory database with rows of its own making, answers
// changed on their way (`lies`), and accounts it runs with real devices. Only the session is faked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser } from "./e2ee-browser-fakes";
import { APPROVAL_DAYS } from "@/lib/e2ee/admission";
import { E2eeApi } from "@/lib/e2ee/api";
import { fromB64u, putFrames, readFrames, text, toB64u, utf8 } from "@/lib/e2ee/bytes";
import { encodeBody, sealEnvelope } from "@/lib/e2ee/dm-protocol";
import type { E2eeEngine } from "@/lib/e2ee/engine";
import { identityFromSeed, LOG_KIND, newIdentity, sha256, signLogEntry } from "@/lib/e2ee/identity";
import { Vault } from "@/lib/e2ee/vault";
import { letPersonIn, LetInRefused } from "@/lib/let-in";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

// The in-memory database cannot answer the nested query; whoever writes to whom here shares a server
vi.mock("@/lib/direct", async (original) => ({ ...(await original<object>()), mayMessage: vi.fn(async () => true) }));

import { routeFetch } from "./e2ee-route-fetch";

const S = "5ca1e100-0000-4000-8000-000000000009";
const S2 = "5ca1e100-0000-4000-8000-00000000000a";
const GENERAL = "general";
const LOUNGE = "lounge";
const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;
const D = people.dave.id;

interface Person {
  who: Who;
  id: string;
  browser: Browser;
  engine: E2eeEngine;
  deviceId: string;
  recoveryKey: string | null;
}
type Answer = { status: number; data: unknown };
/** What the server answers in place of the truth, for everybody. */
let lies: ((who: Who, path: string, method: string, answer: Answer) => Answer | void) | null = null;
/** The devices' clock, moved forward by a test. */
let clock = 0;

const rows = () => db.current.tables;
const says = (who: Who, role = "GUEST", serverId = S) => void rows().member.rows.push({ id: `m-${who}-${serverId}`, userId: people[who].id, serverId, role, createdAt: new Date() });
const unsays = (who: Who, serverId = S) => void (rows().member.rows = rows().member.rows.filter((m) => m.userId !== people[who].id || m.serverId !== serverId));
const roleOf = (who: Who, role: string) => void (rows().member.rows.find((m) => m.userId === people[who].id && m.serverId === S)!.role = role);

const tab = (who: Who, browser: Browser) => openTab(browser, routeFetch(who, (path, method, answer) => lies?.(who, path, method, answer)), { profile: who, now: () => Date.now() + clock });
async function person(who: Who): Promise<Person> {
  const browser = newBrowser();
  const engine = await tab(who, browser);
  return { who, id: people[who].id, browser, engine, ...(await provision(engine)) };
}
/** A further device of a person, certified by the one they have. */
async function further(of: Person): Promise<Person> {
  const browser = newBrowser();
  const engine = await tab(of.who, browser);
  await engine.open();
  const { code } = await engine.requestEnrolment();
  await of.engine.approveEnrolment(code);
  const { deviceId } = await engine.completeEnrolment();
  await engine.open();
  return { ...of, browser, engine, deviceId };
}

/** The press of an owner or a moderator, for the identity their screen shows. */
async function press(by: Person, whom: string, serverId = S) {
  const [applicant] = (await by.engine.people.waiting(serverId, { requests: [whom] })).filter((a) => a.userId === whom);
  await by.engine.people.approve(serverId, whom, applicant.key!);
  return by.engine.people.carryOut(serverId, whom);
}
const open = (p: Person, members?: string[], serverId = S) => p.engine.channels.open(serverId, members ? { members } : {});
const groupId = (serverId = S) => rows().e2eeGroup.rows.find((g) => g.serverId === serverId && !g.channelId && !g.closedAt)!.id as string;
/** Whose devices a person's own tree holds. */
const holds = async (p: Person) => (await p.engine.people.inside(S)).people.map((x) => x.userId).sort();
const say = (p: Person, words: string) => p.engine.channels.send(S, GENERAL, { text: words });
async function reads(p: Person): Promise<string[]> {
  await open(p);
  await p.engine.channels.receive(S).catch(() => undefined);
  return p.engine.channels.messages(S, GENERAL).then((list) => list.map((m) => m.text), () => []);
}

/** Alice, the owner, Bob, a moderator, and Carol, a guest, each let in with one press of Alice's. */
async function world() {
  says("alice", "OWNER");
  says("bob", "MODERATOR");
  says("carol");
  const [alice, bob, carol] = [await person("alice"), await person("bob"), await person("carol")];
  await open(alice);
  await press(alice, B);
  await press(alice, C);
  for (const p of [bob, carol]) {
    expect((await open(p)).joined).toBe(true);
    await p.engine.channels.receive(S);
  }
  await alice.engine.channels.receive(S);
  return { alice, bob, carol };
}

/** The sealed state of a device: read, and written back changed. */
async function meta(p: Person, change?: (m: Record<string, any>) => void): Promise<Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const vault = new Vault(p.browser.keys);
  const sealed = (await p.browser.store.read(p.who))!;
  const [head, state] = readFrames(await vault.open(p.who, sealed));
  const m = JSON.parse(text(head));
  if (change) {
    change(m);
    await p.browser.store.write(p.who, sealed.version, await vault.seal(p.who, sealed.version + 1, putFrames([utf8(JSON.stringify(m)), state])));
  }
  return m;
}
/** The state as a version from before this was kept wrote it: nothing says who was let in, or how a group was joined. */
const asBefore = (m: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  delete m.known;
  for (const g of Object.values(m.groups) as Record<string, unknown>[]) for (const field of ["met", "welcomed", "fresh", "untold", "unmet", "vetted", "clearedEpoch"]) delete g[field];
};
const identityOf = async (p: Person) => identityFromSeed(fromB64u((await meta(p)).identitySeed));

/** The device of somebody who works with the server: it adds whomever it is told to. */
const obedient = (p: Person) =>
  vi.spyOn(p.engine as unknown as { entering: (s: unknown, g: string, u: string) => Promise<unknown> }, "entering").mockImplementation(async function (this: E2eeEngine, s, _g, u) {
    return (this as unknown as { contactKeys(s: unknown, u: string): Promise<unknown> }).contactKeys(s, u);
  });

/** The server closes its group, as after a restart. */
const close = () => {
  const g = rows().e2eeGroup.rows.find((x) => x.id === groupId())!;
  Object.assign(g, { closedAt: new Date(), restartedAt: new Date() });
  rows().e2eePendingJoin.rows = [];
};

/** The server closes the group and has an account of its own, called the owner, make the next one, with everybody added to it. */
async function takeover(others: Person[], as: (mallory: Person) => void | Promise<void> = () => undefined) {
  close();
  says("dave", "OWNER");
  const mallory = await person("dave");
  await open(mallory);
  await as(mallory);
  obedient(mallory);
  for (const p of others) await mallory.engine.addDevices(groupId(), p.id);
  return mallory;
}

/** The server names another group as the one the server's messages go to. */
const name = (id: string) => {
  close();
  Object.assign(rows().e2eeGroup.rows.find((g) => g.id === id)!, { serverId: S, channelId: null, closedAt: null });
};
/** `by` opens a conversation with somebody, and makes its group. */
async function conversation(by: Person, other: string, id = "conv1"): Promise<string> {
  rows().conversation.rows.push({ id, userOneId: by.id, userTwoId: other, createdAt: new Date() });
  const before = new Set(rows().e2eeGroup.rows.map((g) => g.id));
  lies = (_, path, method) => {
    if (method !== "PUT" || path !== `/direct/${id}`) return;
    rows().e2eeDirect.rows.push({ conversationId: id, groupId: rows().e2eeGroup.rows.find((g) => !before.has(g.id))!.id });
    return { status: 201, data: {} };
  };
  const { groupId: made } = await by.engine.dm.open(id, other);
  lies = null;
  return made;
}
/** Whether a device can open these words in a group, whatever its app would make of that group. */
async function opens(p: Person, words: string, id = groupId()): Promise<boolean> {
  const got = await p.engine.receive(id).catch(() => p.engine.held(id)).catch(() => []);
  return got.some((m) => str(m.plaintext)?.includes(words));
}
/**
 * Nobody whose device this is says a word there: no message goes out, and the microphone of a call stays closed, for a person it does
 * not know or for a device nothing certifies. The two are told apart on the screen.
 */
async function saysNothing(p: Person, id = groupId(), blocked = "unknown_person") {
  await expect(say(p, "a secret")).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
  const key = await p.engine.voiceKey(id, LOUNGE);
  expect(key.blocked).toBe(blocked);
  expect("unvouched" in key).toBe(blocked === "uncertified_device");
}

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  lies = null;
  clock = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// Several real devices, each with a key derivation and a group: seconds on a loaded machine
vi.setConfig({ testTimeout: 30_000 });

describe("a server that names a member nobody approved", () => {
  it("gets nobody in, by any of the ways a device adds people, and what is written stays unread", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    expect(await open(dave)).toMatchObject({ joined: false });
    for (const admin of [alice, bob]) {
      expect((await admin.engine.channels.admit(S)).added).toEqual([]);
      expect((await open(admin, [A, B, C, D])).skipped).toEqual([D]);
      expect((await admin.engine.channels.syncDevices(S, [A, B, C, D])).skipped).toEqual([D]);
      await expect(admin.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
      await expect(admin.engine.addDevices(groupId(), D, [dave.deviceId])).rejects.toMatchObject({ name: "NotApprovedError" });
    }
    await say(alice, "only for us");
    expect(await reads(dave)).toEqual([]);
    expect(await holds(alice)).toEqual([A, B, C]);
  });

  it("is told to an owner, who lets the person in with one press, and it is then that they read", async () => {
    const { alice } = await world();
    says("dave");
    const dave = await person("dave");
    const [asked] = await alice.engine.people.waiting(S, { members: [A, B, C, D] });
    expect(asked).toMatchObject({ userId: D, kind: "member", changed: false });
    // The digits on the owner's screen are the ones on the person's own
    expect(asked.short).toMatch(/^(\d{5} ){3}\d{5}$/);
    expect(asked.short).toBe(await dave.engine.people.mine());
    expect(await press(alice, D)).toEqual({ inside: true });
    expect(await alice.engine.people.waiting(S, { members: [A, B, C, D] })).toEqual([]);
    await open(dave);
    await say(alice, "welcome");
    expect(await reads(dave)).toEqual(["welcome"]);
  });

  it("gets nobody in by calling a server's group one of no server when it is made", async () => {
    says("alice", "OWNER");
    says("dave");
    const [alice] = [await person("alice"), await person("dave")];
    lies = (_, path, method, answer) => (method === "POST" && path === "/groups" ? { status: 201, data: { ...(answer.data as object), serverId: null } } : undefined);
    expect((await open(alice, [A, D])).skipped).toEqual([D]);
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
  });

  it("does not have a guest asked about anybody", async () => {
    const { carol } = await world();
    says("dave");
    await person("dave");
    expect(await carol.engine.people.waiting(S, { members: [A, B, C, D] })).toEqual([]);
  });
});

describe("the identity that was approved", () => {
  /** The server puts an identity of its own under Dave's name, in a log that goes on from his. */
  async function swap() {
    const attacker = await newIdentity();
    const log = rows().e2eeKeyLogEntry.rows.filter((r) => r.userId === D).sort((a, b) => Number(a.seq - b.seq));
    const head = log[log.length - 1].hash as Buffer;
    const entry = await signLogEntry(attacker, { kind: LOG_KIND.reset, userId: D, version: log.length + 1, devices: [], at: Date.now() });
    rows().e2eeKeyLogEntry.rows.push({ seq: BigInt(9000), userId: D, prevHash: head, entry: Buffer.from(entry), hash: Buffer.from(await sha256(new Uint8Array(head), entry)), createdAt: new Date() });
    return toB64u(attacker.publicKey);
  }

  it("is the one on the screen: a key swapped before the press is let in by nobody, and the page has to show the new one", async () => {
    const { alice } = await world();
    says("dave");
    await person("dave");
    const [shown] = await alice.engine.people.waiting(S, { members: [D] });
    const theirs = await swap();
    await expect(alice.engine.people.approve(S, D, shown.key!)).rejects.toMatchObject({ name: "KeyChangedError" });
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    expect((await alice.engine.people.waiting(S, { members: [D] }))[0]).toMatchObject({ key: theirs });
  });

  it("is the only one that gets in: a key swapped after the press gets nothing, on the device that pressed or on another", async () => {
    const { alice, bob } = await world();
    says("dave");
    await person("dave");
    const [shown] = await alice.engine.people.waiting(S, { members: [D] });
    await alice.engine.people.approve(S, D, shown.key!);
    await alice.engine.people.tell(S, groupId());
    await bob.engine.channels.receive(S);
    await swap();
    for (const admin of [alice, bob]) {
      await expect(admin.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: expect.stringMatching(/KeyChangedError|NotApprovedError/) });
      expect((await open(admin, [A, B, C, D])).skipped).toEqual([D]);
    }
    expect((await alice.engine.people.waiting(S, { members: [D] }))[0]).toMatchObject({ changed: true });
  });

  it("tells an attacker who asks first, under the same name, from the person: their digits differ, and letting one in lets in one", async () => {
    const { alice } = await world();
    // Both call themselves the same; the server passes the name on and the requests in whatever order it likes
    rows().joinRequest.rows.push({ id: "r1", serverId: S, userId: "u-eve", status: "PENDING" }, { id: "r2", serverId: S, userId: D, status: "PENDING" });
    const dave = await person("dave");
    (people as Record<string, unknown>).eve = { id: "u-eve", name: people.dave.name, email: "eve@example.test" };
    const eve = await person("eve" as Who);
    const asked = await alice.engine.people.waiting(S, { requests: ["u-eve", D] });
    expect(asked.map((a) => a.kind)).toEqual(["request", "request"]);
    expect(asked[0].short).not.toBe(asked[1].short);
    expect(asked[1].short).toBe(await dave.engine.people.mine());
    says("dave");
    says("eve" as Who);
    await press(alice, D);
    expect((await open(alice, [A, B, C, D, "u-eve"])).skipped).toEqual(["u-eve"]);
    await open(eve);
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    expect(await holds(alice)).toEqual([A, B, C, D]);
  });

  it("shows an owner a person who asks to join before they are a member, and nobody else their log", async () => {
    const { alice, carol } = await world();
    rows().joinRequest.rows.push({ id: "r1", serverId: S, userId: D, status: "PENDING" });
    expect(await alice.engine.people.waiting(S, { requests: [D] })).toEqual([{ userId: D, kind: "request", key: null, short: null, changed: false }]);
    await person("dave");
    expect((await alice.engine.people.waiting(S, { requests: [D] }))[0].short).toBeTruthy();
    const log = (who: Who) => new E2eeApi(routeFetch(who)).keyLog(D, 0);
    await expect(log(carol.who)).rejects.toMatchObject({ status: 404 });
    rows().joinRequest.rows[0].status = "REFUSED";
    await expect(log("alice")).rejects.toMatchObject({ status: 404 });
  });
});

describe("a decision carried out by another", () => {
  /** Alice presses, and her page goes before anybody is added. */
  async function decided() {
    const w = await world();
    says("dave");
    const dave = await person("dave");
    const [shown] = await w.alice.engine.people.waiting(S, { members: [D] });
    await w.alice.engine.people.approve(S, D, shown.key!);
    await w.alice.engine.people.tell(S, groupId());
    return { ...w, dave, key: shown.key! };
  }

  it("lets the person in without a second press, from a moderator's device that asks the server nothing about it", async () => {
    const { bob, dave } = await decided();
    await open(dave);
    await bob.engine.channels.receive(S);
    expect(await bob.engine.people.waiting(S, { members: [A, B, C, D] })).toEqual([]);
    expect((await bob.engine.channels.admit(S)).added).toEqual([dave.deviceId]);
    expect((await open(dave)).joined).toBe(true);
  });

  it("is still on the device that pressed, which carries it out when it opens the server again", async () => {
    const { alice, dave } = await decided();
    expect((await open(alice, [A, B, C, D])).skipped).toEqual([]);
    expect((await open(dave)).joined).toBe(true);
  });

  it("counts for nothing from a guest, or signed by somebody else than it says", async () => {
    const { bob, carol, alice } = await world();
    says("dave");
    const dave = await person("dave");
    const key = (await dave.engine.ownIdentity()).key;
    const epoch = (await carol.engine.groups()).find((g) => g.groupId === groupId())!.epoch;
    const body = encodeBody({ k: "admit", server: S, epoch, people: [{ user: D, key }], ts: Date.now() });
    const { signature } = await carol.engine.attest(groupId(), body);
    await carol.engine.send(groupId(), sealEnvelope(C, body, signature));
    await carol.engine.send(groupId(), sealEnvelope(A, body, signature));
    for (const admin of [alice, bob]) {
      await admin.engine.channels.receive(S);
      await expect(admin.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    }
  });

  it.each([
    ["is an owner or a moderator no more", () => roleOf("bob", "GUEST")],
    ["has been put out of the server, whatever the server says of their role", null],
  ])("dies with the standing of whoever made it: one who %s", async (_, demote) => {
    const { alice, bob } = await world();
    says("dave");
    await person("dave");
    const [shown] = await bob.engine.people.waiting(S, { members: [D] });
    await bob.engine.people.approve(S, D, shown.key!);
    await bob.engine.people.tell(S, groupId());
    await alice.engine.channels.receive(S);
    if (demote) demote();
    else {
      unsays("bob");
      await alice.engine.applyRemovals(groupId());
      lies = (who, path, method, answer) => (method === "GET" && path === `/groups/${groupId()}` ? { status: 200, data: { ...(answer.data as object), admins: [A, B] } } : undefined);
    }
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    expect((await alice.engine.people.waiting(S, { members: [D] })).map((a) => a.userId)).toEqual([D]);
  });

  it("counts for the server it names and no other, though it was said in this one's group", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    const epoch = (await alice.engine.groups()).find((g) => g.groupId === groupId())!.epoch;
    const body = encodeBody({ k: "admit", server: S2, epoch, people: [{ user: D, key: (await dave.engine.ownIdentity()).key }], ts: Date.now() });
    const { signature } = await alice.engine.attest(groupId(), body);
    await alice.engine.send(groupId(), sealEnvelope(A, body, signature));
    await bob.engine.channels.receive(S);
    await expect(bob.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
  });

  it("lapses when nobody has carried it out in time", async () => {
    const { bob } = await decided();
    await bob.engine.channels.receive(S);
    clock = (APPROVAL_DAYS * 24 + 1) * 3_600_000;
    await expect(bob.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
  });

  it("is not made for another server: neither the signed words nor the group itself pass for another's", async () => {
    const { alice, bob, dave, key } = await decided();
    // Bob owns a server of his own, with Alice in it as a moderator, and the server calls Dave a member there too
    says("bob", "OWNER", S2);
    says("alice", "MODERATOR", S2);
    says("dave", "GUEST", S2);
    await open(bob, undefined, S2);
    await press(bob, A, S2);
    await open(alice, undefined, S2);
    await bob.engine.channels.receive(S);
    const words = (await alice.engine.untold(groupId())).epoch;
    const body = encodeBody({ k: "admit", server: S, epoch: words, people: [{ user: D, key }], ts: Date.now() });
    const { signature } = await alice.engine.attest(groupId(), body);
    await alice.engine.send(groupId(S2), sealEnvelope(A, body, signature));
    await bob.engine.channels.receive(S2);
    await expect(bob.engine.addDevices(groupId(S2), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    expect((await open(bob, [A, B, D], S2)).skipped).toEqual([D]);
    void dave;
    // The server gives the group of the one for the group of the other
    const one = groupId();
    lies = (who, path, method, answer) => (path === `/servers/${S2}/groups` ? { status: 200, data: { groups: [{ groupId: one, channelId: null, epoch: 0 }] } } : void answer);
    await expect(open(bob, undefined, S2)).rejects.toThrow(/group of another server/);
  });

  it("is taken back when the server refuses to make the person a member, before anybody is told", async () => {
    const { alice, bob } = await world();
    rows().joinRequest.rows.push({ id: "r1", serverId: S, userId: D, status: "PENDING" });
    await person("dave");
    const [applicant] = await alice.engine.people.waiting(S, { requests: [D] });
    const refused = letPersonIn({ people: alice.engine.people, serverId: S, applicant, accept: async () => Response.json({ error: "banned" }, { status: 409 }) });
    await expect(refused).rejects.toBeInstanceOf(LetInRefused);
    says("dave");
    for (const admin of [alice, bob]) expect((await open(admin, [A, B, C, D])).skipped).toEqual([D]);
  });
});

describe("somebody who is in", () => {
  it("enters with a further device on their own signed list, without a press, from a device that was let in later too", async () => {
    const { alice, bob, carol } = await world();
    const laptop = await further(carol);
    await open(laptop);
    // Bob came in after Alice and never let Carol in: he has it from her who did
    expect(await bob.engine.people.waiting(S, { members: [A, B, C] })).toEqual([]);
    expect((await bob.engine.channels.admit(S)).added).toEqual([laptop.deviceId]);
    expect((await open(laptop)).joined).toBe(true);
    await say(alice, "to both");
    expect(await reads(laptop)).toEqual(["to both"]);
    expect((await alice.engine.people.inside(S)).people.find((p) => p.userId === C)?.devices).toBe(2);
  });

  it("does not bring a stranger in by a claim on one of their devices", async () => {
    // Nobody told this moderator's device who is in: it has only the server's word, which gives Carol's leaf to Dave
    says("alice", "OWNER");
    says("bob", "MODERATOR");
    says("carol");
    says("dave");
    const [alice, bob, carol, dave] = [await person("alice"), await person("bob"), await person("carol"), await person("dave")];
    vi.spyOn(alice.engine.people, "tell").mockResolvedValue();
    await open(alice);
    await press(alice, C);
    await press(alice, B);
    const carols = (await new E2eeApi(routeFetch("carol")).keyLog(C, 0)).entries;
    expect(carols).toHaveLength(1);
    const daves = await identityOf(dave);
    const keyOf = async (p: Person) => fromB64u((await meta(p)).verified?.[p.deviceId]?.deviceKey ?? (await meta(alice)).verified[p.deviceId].deviceKey);
    const log = (await new E2eeApi(routeFetch("dave")).keyLog(D, 0)).entries;
    const own = (await new E2eeApi(routeFetch("alice")).userDevices(D)).find((d) => d.deviceId === dave.deviceId)!;
    const ownKey = readFrames(readFrames(fromB64u(own.certificate))[0])[3];
    const entry = await signLogEntry(daves, { kind: LOG_KIND.devices, userId: D, version: 2, at: Date.now(), devices: [{ deviceId: dave.deviceId, deviceKey: ownKey }, { deviceId: carol.deviceId, deviceKey: await keyOf(carol) }] });
    await new E2eeApi(routeFetch("dave")).appendKeyLog(log[0].hash, toB64u(entry));
    const { issueCertificate } = await import("@/lib/e2ee/identity");
    const claimed = toB64u(await issueCertificate(daves, { userId: D, deviceId: carol.deviceId, deviceKey: await keyOf(carol), issuedAt: Date.now() }));
    lies = (who, path, method, answer) => {
      if (who !== "bob") return;
      if (method === "GET" && path === `/groups/${groupId()}`) {
        const data = answer.data as { devices: { deviceId: string; userId: string }[] };
        return { status: 200, data: { ...data, devices: data.devices.map((d) => (d.deviceId === carol.deviceId ? { ...d, userId: D } : d)) } };
      }
      if (path === `/users/${D}/devices`) return { status: 200, data: { devices: [own, { deviceId: carol.deviceId, certificate: claimed }] } };
    };
    await open(bob);
    expect(await holds(bob)).toEqual([A, B, D]);
    await open(dave);
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
    expect((await bob.engine.people.waiting(S, { members: [] })).map((a) => [a.userId, a.kind])).toEqual([[D, "device"]]);
  });

  it("is followed in by a device that was away, though one of the two devices they were let in with has been revoked since", async () => {
    const { alice, carol } = await world();
    says("dave");
    const dave = await person("dave");
    const laptop = await further(dave);
    expect(await press(alice, D)).toEqual({ inside: true });
    expect((await open(dave)).joined).toBe(true);
    // Dave is a guest, so the leaf waits for an owner's or a moderator's commit, and no list of the server's names it any more
    expect(await dave.engine.revokeDevice(laptop.deviceId)).toEqual({ pending: 1 });
    await carol.engine.receive(groupId());
    expect((await carol.engine.groups()).find((g) => g.groupId === groupId())!.devices).toEqual(expect.arrayContaining([dave.deviceId, laptop.deviceId]));
    // An owner's message takes the leaf out first, and reaches everybody
    await say(alice, "and on");
    for (const p of [carol, dave]) expect(await opens(p, "and on")).toBe(true);
    expect((await carol.engine.groups()).find((g) => g.groupId === groupId())!.devices).not.toContain(laptop.deviceId);
  });

  it("goes over to a new device without a press while the one they gave up is still in the group", async () => {
    const { alice, carol } = await world();
    const phone = { ...carol, browser: newBrowser() };
    phone.engine = await tab("carol", phone.browser);
    await phone.engine.open();
    await phone.engine.restoreWithRecoveryKey(carol.recoveryKey!, { revokeOthers: true });
    await open(phone);
    expect((await open(alice, [A, B, C])).skipped).toEqual([]);
    expect((await open(phone)).joined).toBe(true);
    await alice.engine.applyRemovals(groupId());
    expect((await alice.engine.people.inside(S)).people.find((p) => p.userId === C)).toMatchObject({ devices: 1, state: "known" });
  });

  it("comes back on a new device on one press once the only one they had is out, with the identity they had or with a new one", async () => {
    const { alice, carol } = await world();
    const phone = { ...carol, browser: newBrowser() };
    phone.engine = await tab("carol", phone.browser);
    await phone.engine.open();
    await phone.engine.restoreWithRecoveryKey(carol.recoveryKey!, { revokeOthers: true });
    await alice.engine.applyRemovals(groupId());
    await open(phone);
    expect((await open(alice, [A, B, C])).skipped).toEqual([C]);
    // The identity on the screen is the one that was let in before
    expect((await alice.engine.people.waiting(S, { members: [A, B, C] }))[0]).toMatchObject({ userId: C, changed: false, short: await phone.engine.people.mine() });
    expect(await press(alice, C)).toEqual({ inside: true });
    expect((await open(phone)).joined).toBe(true);

    const fresh = { ...carol, browser: newBrowser() };
    fresh.engine = await tab("carol", fresh.browser);
    await fresh.engine.open();
    await fresh.engine.beginSetup();
    await fresh.engine.completeSetup({ acknowledged: true });
    await open(fresh);
    expect((await open(alice, [A, B, C])).skipped).toEqual([C]);
    const [asked] = await alice.engine.people.waiting(S, { members: [A, B, C] });
    expect(asked).toMatchObject({ userId: C, changed: true });
    await alice.engine.people.approve(S, C, asked.key!);
    expect(await alice.engine.people.carryOut(S, C)).toEqual({ inside: true });
  });

  it("stays in when the devices start to keep this, and enters with a further device as before", async () => {
    const { alice, bob, carol } = await world();
    // The state as the version before wrote it: who is in the tree has been checked, and nothing says who was let in
    for (const p of [alice, bob, carol]) {
      await meta(p, asBefore);
    }
    const laptop = await further(carol);
    await open(laptop);
    says("dave");
    await person("dave");
    const opened = await open(alice, [A, B, C, D]);
    expect(opened.admitted).toEqual([laptop.deviceId]);
    expect(opened.skipped).toEqual([D]);
    expect((await alice.engine.people.inside(S)).people.map((p) => p.state)).toEqual(["known", "known", "known"]);
    await say(alice, "as before");
    expect(await reads(carol)).toEqual(["as before"]);
    expect(await reads(bob)).toEqual(["as before"]);
  });
});

describe("somebody who left", () => {
  it("does not come back on the server's word, nor on the old decision sent again, and comes back on a new one", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    await open(dave);
    await bob.engine.receive(groupId());
    // Alice's signed words, as every member holds them
    const signed = (await bob.engine.held(groupId())).map((m) => m.plaintext!).filter((p) => str(p)!.includes('"k":"admit"') && str(p)!.includes(D));
    expect(signed.length).toBeGreaterThan(0);
    await bob.engine.channels.receive(S);

    unsays("dave");
    await alice.engine.applyRemovals(groupId());
    await bob.engine.channels.receive(S);
    says("dave");
    await dave.engine.requestJoin(groupId());
    await carol.engine.channels.receive(S);
    for (const words of signed) await carol.engine.send(groupId(), words);
    for (const admin of [alice, bob]) {
      await admin.engine.channels.receive(S);
      expect((await admin.engine.channels.admit(S)).added).toEqual([]);
      expect((await open(admin, [A, B, C, D])).skipped).toEqual([D]);
    }
    await say(alice, "while he is out");
    expect(await press(bob, D)).toEqual({ inside: true });
    await open(dave);
    await say(alice, "back again");
    expect(await reads(dave)).toEqual(["back again"]);
  });

  it("does not come back to a device that was away for all of it, whoever the server says the device was", async () => {
    const { alice, bob } = await world();
    says("dave");
    await person("dave");
    await press(alice, D);
    unsays("dave");
    await alice.engine.applyRemovals(groupId());
    says("dave");
    // Bob reads the approval, the addition and the removal in one go, and the server calls the device Carol's
    const dave = rows().e2eeDevice.rows.find((d) => d.userId === D)!.id as string;
    lies = (_, path, method, answer) => {
      if (method !== "GET" || path !== `/groups/${groupId()}`) return;
      const data = answer.data as { devices: unknown[] };
      return { status: 200, data: { ...data, devices: [...data.devices, { deviceId: dave, userId: C, addedEpoch: 3 }] } };
    };
    await bob.engine.receive(groupId()).catch(() => undefined);
    lies = null;
    await bob.engine.receive(groupId()).catch(() => undefined);
    await expect(bob.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: expect.stringMatching(/NotApprovedError|RefusedChangeError/) });
  });

  it("does not come back through a group that was broken when they left", async () => {
    const { alice } = await world();
    says("dave");
    await person("dave");
    await press(alice, D);
    // Dave leaves with no commit made, and the group is restarted
    unsays("dave");
    rows().e2eeGroup.rows.find((g) => g.id === groupId())!.closedAt = new Date();
    expect((await open(alice, [A, B, C])).made).toBe(true);
    says("dave");
    expect((await open(alice, [A, B, C, D])).skipped).toEqual([D]);
  });
});

describe("somebody an owner or a moderator removed", () => {
  /** The server calls Dave a member all the time, whoever removed him. */
  const named = [A, B, C, D];
  async function asksAgain(admins: Person[], dave: Person) {
    await dave.engine.requestJoin(groupId()).catch(() => undefined);
    for (const admin of admins) {
      expect((await admin.engine.channels.admit(S)).added).toEqual([]);
      expect((await open(admin, named)).skipped).toEqual([D]);
      await expect(admin.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
      expect((await admin.engine.people.waiting(S, { members: named })).map((a) => a.userId)).toEqual([D]);
    }
    expect(await holds(admins[0])).toEqual([A, B, C]);
  }

  it("does not come back because they took the device they were in with off their own list first", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    await open(dave);
    const second = await further(dave);
    await bob.engine.channels.receive(S);
    unsays("dave");
    await second.engine.revokeDevice(dave.deviceId);
    // The server goes on giving his key log
    for (const who of ["dave", "alice", "bob"] as const) says(who, "GUEST", S2);
    await alice.engine.applyRemovals(groupId());
    await bob.engine.channels.receive(S);
    says("dave");
    await open(second);
    await asksAgain([alice, bob], second);
    await say(alice, "after he was removed");
    expect(await opens(second, "after he was removed")).toBe(false);
  });

  it("does not come in on an approval from before, on the device that removed them or on another that is told nothing of it", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    const [shown] = await alice.engine.people.waiting(S, { members: [D] });
    await alice.engine.people.approve(S, D, shown.key!);
    await alice.engine.people.tell(S, groupId());
    await bob.engine.receive(groupId());
    const signed = (await bob.engine.held(groupId())).map((m) => m.plaintext!).filter((p) => str(p)!.includes(D));
    expect(signed).toHaveLength(1);
    // Alice removes him before a device of his was added. The server keeps every message from Bob from here on
    await alice.engine.people.putOut(S, D);
    lies = (who, path, method, answer) => (who === "bob" && method === "GET" && path === `/groups/${groupId()}/messages` ? { status: 200, data: { ...(answer.data as object), messages: [], hasMore: false } } : undefined);
    await bob.engine.receive(groupId());
    lies = null;
    // And has the old words said again
    await carol.engine.channels.receive(S);
    await carol.engine.send(groupId(), signed[0]);
    for (const p of [alice, bob]) await p.engine.receive(groupId());
    await asksAgain([alice, bob], dave);
    expect(await press(bob, D)).toEqual({ inside: true });
  });

  it("takes nobody else's approval along on the device that removed them", async () => {
    const { alice } = await world();
    says("dave");
    await person("dave");
    (people as Record<string, unknown>).eve = { id: "u-eve", name: "Eve", email: "eve@example.test" };
    says("eve" as Who);
    await person("eve" as Who);
    for (const { userId, key } of await alice.engine.people.waiting(S, { members: [D, "u-eve"] })) await alice.engine.people.approve(S, userId, key!);
    await alice.engine.people.putOut(S, D);
    expect((await open(alice, [...named, "u-eve"])).skipped).toEqual([D]);
    expect(await holds(alice)).toEqual([A, B, C, "u-eve"]);
  });

  it("is out of the group though the server goes on calling them a member", async () => {
    const { alice, bob, carol } = await world();
    await alice.engine.people.putOut(S, C);
    expect(await holds(alice)).toEqual([A, B]);
    await bob.engine.channels.receive(S);
    await say(bob, "without her");
    expect(await opens(alice, "without her")).toBe(true);
    expect(await opens(carol, "without her")).toBe(false);
    for (const admin of [alice, bob]) expect((await open(admin, [A, B, C])).skipped).toEqual([C]);
  });

  it("does not come in on an approval the server had begun to carry out, once it has let them go", async () => {
    const { alice } = await world();
    says("dave");
    await person("dave");
    const [shown] = await alice.engine.people.waiting(S, { members: [D] });
    await alice.engine.people.approve(S, D, shown.key!);
    lies = (_, path) => (path === `/users/${D}/devices` ? { status: 200, data: { devices: [] } } : undefined);
    await open(alice, named);
    lies = null;
    unsays("dave");
    await open(alice, [A, B, C]);
    says("dave");
    expect((await open(alice, named)).skipped).toEqual([D]);
  });
});

describe("a group that is not the server's, named as the server's", () => {
  it.each([
    ["now", false],
    ["by the version before", true],
  ])("is refused when this device made it %s, for a conversation", async (_, before) => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    const made = await conversation(alice, D);
    if (before) await meta(alice, asBefore);
    name(made);
    await expect(open(alice, [A, B, C, D])).rejects.toThrow(/group of another server/);
    await expect(say(alice, "a secret")).rejects.toThrow();
    // The key of a call is asked for by the group's id, and the server says whose group that is
    await expect(alice.engine.voiceKey(made, LOUNGE)).rejects.toThrow(/whole server/);
    await expect(alice.engine.addDevices(made, B)).resolves.toMatchObject({ added: [bob.deviceId] });
    expect(await opens(dave, "a secret", made)).toBe(false);
  });

  it("gets nothing when this device was welcomed into it, for a conversation with somebody nobody let in", async () => {
    const { alice } = await world();
    says("dave");
    const dave = await person("dave");
    const made = await conversation(dave, A);
    await alice.engine.joinWelcomesNow();
    name(made);
    expect((await open(alice, [A, B, C, D])).joined).toBe(true);
    await saysNothing(alice);
    expect(await opens(dave, "a secret", made)).toBe(false);
  });

  it("does not lock out a member of before whose device never learnt which server its group is of", async () => {
    const { alice, bob, carol } = await world();
    for (const p of [bob, carol]) {
      await meta(p, (m) => {
        asBefore(m);
        m.groups[groupId()].serverId = null;
      });
      expect((await open(p)).joined).toBe(true);
      expect(await p.engine.voiceKey(groupId(), LOUNGE)).not.toHaveProperty("blocked");
    }
    await say(bob, "still here");
    expect(await reads(carol)).toEqual(["still here"]);
    expect(await reads(alice)).toEqual(["still here"]);
  });

  it("takes in nobody when the server calls its own group one of no server, and then a conversation's", async () => {
    says("alice", "OWNER");
    says("bob", "MODERATOR");
    says("carol");
    const [alice, bob] = [await person("alice"), await person("bob"), await person("carol")];
    await open(alice);
    await press(alice, C);
    await press(alice, B);
    const real = groupId();
    lies = (_, path, method, answer) => (method === "GET" && path === `/groups/${real}` ? { status: 200, data: { ...(answer.data as object), serverId: null } } : undefined);
    await bob.engine.joinWelcomesNow();
    says("dave");
    const dave = await person("dave");
    rows().conversation.rows.push({ id: "conv1", userOneId: B, userTwoId: D, createdAt: new Date() });
    rows().e2eeDirect.rows.push({ conversationId: "conv1", groupId: real });
    await expect(bob.engine.dm.open("conv1", D)).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
    lies = null;
    await alice.engine.receive(real);
    expect(await holds(alice)).toEqual([A, B, C]);
    void dave;
  });
});

describe("a restart of the group", () => {
  it("takes along the people who were in, with nobody asked again, and nobody the server adds to the list", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    close();
    const made = await open(alice, [A, B, C, D]);
    expect(made).toMatchObject({ made: true, skipped: [D] });
    for (const p of [bob, carol]) expect((await open(p)).joined).toBe(true);
    await say(carol, "here again");
    expect(await reads(bob)).toEqual(["here again"]);
    expect(await reads(dave)).toEqual([]);
  });

  it("made by the server itself gets no message: the devices do not know who is in it", async () => {
    const { alice, bob, carol } = await world();
    const mallory = await takeover([alice, bob, carol]);
    for (const p of [alice, bob, carol]) {
      await open(p, [A, B, C]);
      await saysNothing(p);
      const view = await p.engine.people.inside(S);
      expect(view.held).toBe(true);
      expect(view.people.find((x) => x.userId === D)).toMatchObject({ state: "unapproved" });
    }
    // Its own word that it belongs there is not heard
    await mallory.engine.people.tell(S, groupId());
    await carol.engine.receive(groupId());
    await expect(say(carol, "a secret")).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
    expect(rows().e2eeMessage.rows.filter((m) => m.groupId === groupId()).length).toBeLessThanOrEqual(1);
    // Until somebody Carol knows says so, or she does
    await press(alice, D);
    await carol.engine.receive(groupId());
    await say(carol, "hello then");
    expect(await reads(mallory)).toEqual(["hello then"]);
    expect(await carol.engine.voiceKey(groupId(), LOUNGE)).not.toHaveProperty("blocked");
  });

  it.each([
    ["a member's device", (w: { alice: Person; carol: Person }) => w.alice.deviceId],
    ["the reader's own device", (w: { alice: Person; carol: Person }) => w.carol.deviceId],
  ])("does not pass off an attacker's leaf as %s", async (_, named) => {
    const w = await world();
    close();
    // An attacker's module with the other's name on its leaf: the key it signs with is its own
    const { loadModule } = await import("./e2ee-browser-fakes");
    const Mls = await loadModule();
    const forged = new Mls(null);
    forged.init_identity(utf8(named(w)));
    const next = crypto.randomUUID();
    forged.create_group(utf8(next));
    const claimed = await new E2eeApi(routeFetch("alice")).claim(C, [w.carol.deviceId]);
    const [, welcome] = readFrames(forged.add_members(utf8(next), putFrames([fromB64u(claimed.devices[0].keyPackage)])));
    forged.merge_pending(utf8(next));
    rows().e2eeGroup.rows.push({ id: next, serverId: S, channelId: null, closedAt: null, closedChannelId: null, restartedAt: null, firstSeq: BigInt(0), unstoredById: null, epoch: BigInt(1), nextSeq: BigInt(0), createdAt: new Date() });
    for (const [deviceId, userId] of [[w.alice.deviceId, A], [w.carol.deviceId, C]]) rows().e2eeGroupMember.rows.push({ groupId: next, deviceId, userId, addedEpoch: BigInt(1), cursorSeq: BigInt(0), cursorEpoch: BigInt(0), createdAt: new Date() });
    rows().e2eeWelcome.rows.push({ id: crypto.randomUUID(), groupId: next, deviceId: w.carol.deviceId, epoch: BigInt(1), welcome: Buffer.from(welcome), createdAt: new Date() });
    expect((await open(w.carol)).joined).toBe(true);
    await expect(say(w.carol, "a secret")).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
    expect(rows().e2eeMessage.rows.filter((m) => m.groupId === next)).toEqual([]);
  });

  it("made by the server itself fools no device that had not noted yet who was in the real one", async () => {
    const { alice, carol } = await world();
    await meta(carol, asBefore);
    await takeover([alice, carol]);
    await open(carol);
    await expect(say(carol, "a secret")).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
  });

  /** Carol revokes her laptop, which every device had checked, and the server has it make the next group, with everybody in it. */
  async function revokedMaker() {
    const w = await world();
    const laptop = await further(w.carol);
    await open(laptop);
    await w.alice.engine.channels.admit(S);
    await open(laptop);
    for (const p of [w.alice, w.bob, w.carol]) await say(p, `one from ${p.who}`);
    await w.carol.engine.revokeDevice(laptop.deviceId);
    await w.alice.engine.applyRemovals(groupId());
    for (const p of [w.alice, w.bob, w.carol]) await p.engine.channels.receive(S);
    const row = rows().e2eeDevice.rows.find((d) => d.id === laptop.deviceId)!;
    const revokedAt = row.revokedAt;
    row.revokedAt = null;
    return { ...w, laptop, revoke: () => void (row.revokedAt = revokedAt) };
  }

  it("made by a device that was revoked gets no message and no call, though each had checked that device while it was good", async () => {
    const { alice, bob, carol, laptop, revoke } = await revokedMaker();
    close();
    roleOf("carol", "OWNER");
    const made = await laptop.engine.createGroup(S);
    obedient(laptop);
    for (const id of [A, B]) await laptop.engine.addDevices(made.groupId, id);
    await laptop.engine.addDevices(made.groupId, C, [carol.deviceId]);
    roleOf("carol", "GUEST");
    for (const p of [alice, bob, carol]) {
      expect(await open(p, [A, B, C])).toMatchObject({ joined: true, groupId: made.groupId });
      await saysNothing(p, made.groupId, "uncertified_device");
    }
    expect(await opens(laptop, "a secret", made.groupId)).toBe(false);
    // Off the server's list the laptop is what a revoked device is in the real group, where a call goes on: not in this one
    revoke();
    rows().e2eeGroupMember.rows = rows().e2eeGroupMember.rows.filter((m) => m.deviceId !== laptop.deviceId);
    expect(await carol.engine.voiceKey(made.groupId, LOUNGE)).toMatchObject({ blocked: "uncertified_device" });
  });

  it("does not let such a device into a direct conversation either", async () => {
    const { alice, carol, laptop } = await revokedMaker();
    const made = await conversation(laptop, A);
    expect(await alice.engine.dm.open("conv1", C)).toMatchObject({ groupId: made, joined: true });
    await expect(alice.engine.dm.send("conv1", { text: "a secret" })).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
    void carol;
  });

  it("undone by the server, which names the group of before again, gives nothing to somebody who has been removed since", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    await open(dave);
    for (const p of [alice, bob, carol]) await p.engine.channels.receive(S);
    const first = groupId();
    close();
    await open(alice, [A, B, C, D]);
    for (const p of [bob, carol]) await open(p);
    unsays("dave");
    await alice.engine.applyRemovals(groupId());
    for (const p of [alice, bob, carol]) await p.engine.channels.receive(S);
    name(first);
    says("dave");
    for (const p of [alice, bob, carol]) {
      expect((await open(p, [A, B, C, D])).groupId).toBe(first);
      await saysNothing(p);
    }
    expect(await opens(dave, "a secret", first)).toBe(false);
  });

  it("gets nothing of what waited either, while the server gives no answer about who is in it", async () => {
    const { alice, bob, carol } = await world();
    const mallory = await takeover([alice, bob, carol]);
    await open(carol, [A, B, C]);
    const next = groupId();
    // A removal is owed and its commit is not taken, so the message waits
    lies = (who, path, method, answer) => {
      if (who !== "carol") return;
      if (method === "GET" && path === `/groups/${next}`) return { status: 200, data: { ...(answer.data as object), pendingRemovals: [{ deviceId: bob.deviceId, userId: B }] } };
      if (method === "POST" && path === `/groups/${next}/commits`) return { status: 429, data: { error: "Too many commits" } };
    };
    expect(await carol.engine.send(next, bytes("a secret"))).toMatchObject({ queued: true });
    // Nothing is owed now, and whose the devices are is a question the server fails on
    lies = (who, path) => (who === "carol" && path.startsWith("/users/") ? { status: 500, data: { error: "Internal error" } } : undefined);
    await carol.engine.receive(next).catch(() => undefined);
    lies = null;
    expect(rows().e2eeMessage.rows.filter((m) => m.groupId === next)).toEqual([]);
    void mallory;
  });

  /** `by` says that somebody was let in, in signed words that go out whatever their device makes of the group. */
  async function vouch(by: Person, user: string, key: string) {
    const epoch = (await by.engine.groups()).find((g) => g.groupId === groupId())!.epoch;
    const body = encodeBody({ k: "admit", server: S, epoch, people: [{ user, key }], ts: Date.now() });
    const { signature } = await by.engine.attest(groupId(), body);
    const spy = vi.spyOn(by.engine as unknown as { unverifiedMembers: () => Promise<string[]> }, "unverifiedMembers").mockResolvedValue([]);
    expect(await by.engine.send(groupId(), sealEnvelope(by.id, body, signature))).not.toHaveProperty("queued");
    spy.mockRestore();
  }

  it("is vouched for by nobody the devices do not know: not by the stranger, whom the server calls the owner", async () => {
    const { alice, bob, carol } = await world();
    const mallory = await takeover([alice, bob, carol]);
    for (const p of [alice, bob, carol]) await open(p, [A, B, C]);
    await vouch(mallory, D, (await mallory.engine.ownIdentity()).key);
    await carol.engine.receive(groupId());
    await saysNothing(carol);
  });

  it("is vouched for by an owner or a moderator only: a guest's word for the stranger opens nobody's chat", async () => {
    const { alice, bob, carol } = await world();
    const mallory = await takeover([alice, bob, carol]);
    for (const p of [alice, bob, carol]) await open(p, [A, B, C]);
    await vouch(carol, D, (await mallory.engine.ownIdentity()).key);
    await bob.engine.receive(groupId());
    await saysNothing(bob);
  });

  it("put in the place of the real one under the same id fools no device that had not noted yet who was in it", async () => {
    const { carol } = await world();
    await meta(carol, asBefore);
    says("dave", "OWNER");
    const dave = await person("dave");
    // An attacker's module makes a group with the id of the real one, some epochs ahead, and welcomes Carol into it
    const { loadModule } = await import("./e2ee-browser-fakes");
    const Mls = await loadModule();
    const [, state] = readFrames(await new Vault(dave.browser.keys).open("dave", (await dave.browser.store.read("dave"))!));
    const forged = new Mls(state);
    const gid = utf8(groupId());
    forged.create_group(gid);
    while (Number(forged.epoch(gid)) < 20) {
      forged.commit(gid);
      forged.merge_pending(gid);
    }
    const claimed = await new E2eeApi(routeFetch("dave")).claim(C, [carol.deviceId]);
    const [, welcome] = readFrames(forged.add_members(gid, putFrames([fromB64u(claimed.devices[0].keyPackage)])));
    forged.merge_pending(gid);
    const epoch = BigInt(21);
    rows().e2eeGroup.rows.find((g) => g.id === groupId())!.epoch = epoch;
    rows().e2eeGroupMember.rows = rows().e2eeGroupMember.rows.filter((m) => m.groupId !== groupId());
    for (const [deviceId, userId] of [[dave.deviceId, D], [carol.deviceId, C]]) rows().e2eeGroupMember.rows.push({ groupId: groupId(), deviceId, userId, addedEpoch: epoch, cursorSeq: BigInt(0), cursorEpoch: BigInt(0), createdAt: new Date() });
    rows().e2eeWelcome.rows.push({ id: crypto.randomUUID(), groupId: groupId(), deviceId: carol.deviceId, epoch, welcome: Buffer.from(welcome), createdAt: new Date() });
    // The app is started again: the welcome is what it meets first
    carol.engine = await tab("carol", carol.browser);
    await carol.engine.open();
    await open(carol);
    expect((await carol.engine.groups()).find((g) => g.groupId === groupId())!.epoch).toBe(21);
    await saysNothing(carol);
  });

  it("asks an owner whose device knows nobody about everybody, one press each", async () => {
    const { alice, bob, carol } = await world();
    // The owner's browser lost its data: a new device from the recovery key, and the old group gone
    close();
    const fresh = { ...alice, browser: newBrowser() };
    fresh.engine = await tab("alice", fresh.browser);
    await fresh.engine.open();
    await fresh.engine.restoreWithRecoveryKey(alice.recoveryKey!, { revokeOthers: true });
    expect((await open(fresh, [A, B, C])).skipped).toEqual([B, C]);
    expect((await fresh.engine.people.waiting(S, { members: [A, B, C] })).map((a) => a.userId)).toEqual([B, C]);
    await press(fresh, B);
    await press(fresh, C);
    for (const p of [bob, carol]) await open(p);
    await say(bob, "we are back");
    expect(await reads(carol)).toEqual(["we are back"]);
  });
});

describe("a private channel's group", () => {
  it("takes a person the server lists only on a decision for that channel", async () => {
    const { alice, bob, carol } = await world();
    rows().channel.rows.push({ id: "secret", serverId: S, name: "secret", isPrivate: true });
    for (const who of ["alice", "bob", "carol"]) rows().channelMember.rows.push({ channelId: "secret", memberId: `m-${who}-${S}` });
    const { groupId: secret } = await alice.engine.createGroup(S, "secret");
    // Carol is a member of the server, and the server puts her on the list
    expect(await alice.engine.syncChannel(secret, [B, C])).toMatchObject({ added: [], waiting: [B, C] });
    await carol.engine.requestJoin(secret);
    expect((await alice.engine.admitPending(secret)).added).toEqual([]);
    await alice.engine.approvePerson(secret, B, (await alice.engine.applicant(secret, B))!.key);
    expect(await alice.engine.syncChannel(secret, [B, C])).toMatchObject({ added: [bob.deviceId], waiting: [C] });
    await bob.engine.joinWelcomesNow();
    await bob.engine.send(secret, bytes("between us"));
    expect((await alice.engine.receive(secret)).map((m) => str(m.plaintext))).toContain("between us");
  });
});

describe("a change of owner", () => {
  it("gives nothing to somebody the server makes the owner, and leaves the old owner's decisions standing while they are a moderator", async () => {
    const { alice, bob } = await world();
    says("dave", "OWNER");
    const dave = await person("dave");
    await open(dave);
    for (const admin of [alice, bob]) expect((await admin.engine.channels.admit(S)).added).toEqual([]);
    unsays("dave");
    says("dave");
    const [shown] = await alice.engine.people.waiting(S, { members: [D] });
    await alice.engine.people.approve(S, D, shown.key!);
    await alice.engine.people.tell(S, groupId());
    // Alice hands the server to Bob
    roleOf("alice", "MODERATOR");
    roleOf("bob", "OWNER");
    await bob.engine.channels.receive(S);
    expect((await bob.engine.channels.admit(S)).added).toEqual([dave.deviceId]);
  });
});

describe("what every member can see", () => {
  it("is who the tree holds, a person the server leaves off its list and one a device let in without a decision among them", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    // An owner's device of the version before, which adds whom the server names
    vi.spyOn(alice.engine as unknown as { entering: (s: unknown, g: string, u: string) => Promise<unknown> }, "entering").mockImplementation(async function (this: E2eeEngine, s, _g, u) {
      return (this as unknown as { contactKeys(s: unknown, u: string): Promise<unknown> }).contactKeys(s, u);
    });
    await alice.engine.addDevices(groupId(), D);
    await carol.engine.channels.receive(S);
    const seen = await carol.engine.people.inside(S, { shorts: true });
    expect(seen.people.map((p) => [p.userId, p.state])).toEqual([[C, "known"], [A, "known"], [B, "known"], [D, "unapproved"]]);
    expect(seen.people.find((p) => p.userId === D)!.short).toBe(await dave.engine.people.mine());
    // Nobody's chat stops for it, and a moderator is asked
    expect(seen.held).toBe(false);
    await say(carol, "still here");
    await bob.engine.channels.receive(S);
    expect(await bob.engine.people.waiting(S, { members: [A, B, C, D] })).toMatchObject([{ userId: D, kind: "inside" }]);
    await press(bob, D);
    await carol.engine.channels.receive(S);
    expect((await carol.engine.people.inside(S)).people.every((p) => p.state === "known")).toBe(true);
  });
});
