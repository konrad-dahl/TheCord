// @vitest-environment node
// Who gets into a server's encrypted group (lib/e2ee/admission.ts, people.ts): the engine on the real /api/e2ee routes, against a
// server that names people nobody approved. The hostile server is the in-memory database with rows of its own making, answers
// changed on their way (`lies`), and accounts it runs with real devices. Only the session is faked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser } from "./e2ee-browser-fakes";
import { APPROVAL_DAYS, mayEnter, type EntryFacts, type Known } from "@/lib/e2ee/admission";
import { ApiError, E2eeApi } from "@/lib/e2ee/api";
import { fromB64u, putFrames, readFrames, text, toB64u, utf8 } from "@/lib/e2ee/bytes";
import { encodeBody, sealEnvelope } from "@/lib/e2ee/dm-protocol";
import type { E2eeEngine } from "@/lib/e2ee/engine";
import { RefusedChangeError } from "@/lib/e2ee/errors";
import { identityFromSeed, LOG_KIND, newIdentity, sha256, signLogEntry } from "@/lib/e2ee/identity";
import { Vault } from "@/lib/e2ee/vault";
import { letPersonIn, LetInRefused } from "@/lib/let-in";
import { resetLimits } from "@/lib/limits";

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
async function press(by: Person, whom: string, serverId = S): Promise<{ inside: boolean }> {
  resetLimits();
  const [applicant] = (await by.engine.people.waiting(serverId, { requests: [whom] })).filter((a) => a.userId === whom);
  await by.engine.people.approve(serverId, whom, applicant.key!);
  return by.engine.people.carryOut(serverId, whom);
}
const open = (p: Person, members?: string[], serverId = S) => p.engine.channels.open(serverId, members ? { members } : {});
const groupId = (serverId = S) => rows().e2eeGroup.rows.find((g) => g.serverId === serverId && !g.channelId && !g.closedAt)!.id as string;
/** Whose devices a person's own tree holds. */
const holds = async (p: Person) => (await p.engine.people.inside(S)).people.map((x) => x.userId).sort();
const say = (p: Person, words: string) => {
  // What a person writes in one test is not what the server's limits are tested with
  resetLimits();
  return p.engine.channels.send(S, GENERAL, { text: words });
};
async function reads(p: Person): Promise<string[]> {
  await open(p);
  await p.engine.channels.receive(S).catch(() => undefined);
  return p.engine.channels.messages(S, GENERAL).then((list) => list.map((m) => m.text), () => []);
}

/** Somebody else who is called a member, and whom nobody let in. */
async function stranger(): Promise<Person> {
  (people as Record<string, unknown>).eve = { id: "u-eve", name: "Eve", email: "eve@example.test" };
  says("eve" as Who);
  return person("eve" as Who);
}
/** Dave, called a member and let in with one press of `by`'s; everybody has read of it. */
async function withDave(by: Person, others: Person[]): Promise<Person> {
  says("dave");
  const dave = await person("dave");
  await press(by, D);
  expect((await open(dave)).joined).toBe(true);
  for (const p of [dave, ...others]) await p.engine.channels.receive(S);
  return dave;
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
  delete m.reads;
  for (const g of Object.values(m.groups) as Record<string, unknown>[]) for (const field of ["people", "named", "claimed", "own", "spoke", "direct", "removing", "last", "welcomed", "fresh", "untold", "unmet", "vetted", "clearedEpoch", "placed", "marks", "dropped"]) delete g[field];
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
/**
 * Whether a device can open these words in a group, whatever its app would make of that group. A device that is out of the group, or
 * that stops at a change it refuses, answers with what it holds; any other failure is the test's own and is thrown. Each use for "no"
 * has a "yes" beside it, from a device that is in or from the same one while it was.
 */
async function opens(p: Person, words: string, id = groupId()): Promise<boolean> {
  // One whom no welcome has reached was never in it. Every one that waits is taken first
  if (!(await p.engine.joinWelcomesNow()).some((g) => g.groupId === id)) return false;
  const got = await p.engine.receive(id).catch((error) => {
    if (error instanceof RefusedChangeError || (error instanceof ApiError && error.status === 404)) return p.engine.held(id);
    throw error;
  });
  return got.some((m) => str(m.plaintext)?.includes(words));
}
/** The messages the server holds for a group. */
const stored = (id: string) => rows().e2eeMessage.rows.filter((m) => m.groupId === id).length;
/**
 * Nobody whose device this is says a word there: no message goes out, and the microphone of a call stays closed, for a person it does
 * not know or for a device nothing certifies. The two are told apart on the screen.
 */
async function saysNothing(p: Person, id = groupId(), blocked = "unknown_person") {
  resetLimits();
  const before = stored(id);
  await expect(say(p, "a secret")).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
  expect(stored(id)).toBe(before);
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

describe("the rule by which a device adds somebody", () => {
  const DAY = 86_400_000;
  const seats: Record<string, string> = { [A]: "key-a", [B]: "key-b" };
  const facts: EntryFacts = { me: A, now: 30 * DAY, admins: [B], seated: (id) => seats[id] };
  const approved = (by: string, byKey: string, at = facts.now): Known => ({ key: "key-d", how: "approved", by, byKey, at });
  const seated = (key: string | undefined) => ({ seated: () => key });
  it.each<[string, Known | undefined, Partial<EntryFacts>, boolean]>([
    ["nobody decided about", undefined, seated("key-d"), false],
    ["this person approved", approved(A, "key-a"), {}, true],
    ["this person approved with an identity they have replaced", approved(A, "key-old"), {}, false],
    ["this person approved too long ago", approved(A, "key-a", facts.now - APPROVAL_DAYS * DAY - 1), {}, false],
    ["a moderator in the group approved", approved(B, "key-b"), {}, true],
    ["somebody approved who is a moderator no more", approved(B, "key-b"), { admins: [] }, false],
    ["a moderator approved who is out of the group", approved(B, "key-b"), seated(undefined), false],
    ["a moderator approved with another identity than they are in with", approved(B, "key-old"), {}, false],
    ["was let in and has a device in the group", { key: "key-d", how: "in" }, seated("key-d"), true],
    ["was let in and has none in it", { key: "key-d", how: "in" }, {}, false],
    ["was let in and is in it with another identity", { key: "key-d", how: "in" }, seated("key-x"), false],
    ["was only found in the group", { key: "key-d", how: "told" }, seated("key-d"), false],
  ])("for one who (or whom): %s", (_, known, over, enters) => {
    expect(mayEnter(D, known, "key-d", { ...facts, ...over })).toBe(enters);
    expect(mayEnter(D, known, "key-other", { ...facts, ...over })).toBe(false);
  });
});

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
    // Taking the new key for a contact's, as the direct messages offer, lets nobody in here
    await alice.engine.acceptKeyChange(D, (await alice.engine.contact(D)).identityKey);
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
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

  it("lets the person in without a second press, on the owner's device, which has let the moderator in who decided", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    await open(dave);
    const [shown] = await bob.engine.people.waiting(S, { members: [D] });
    await bob.engine.people.approve(S, D, shown.key!);
    await bob.engine.people.tell(S, groupId());
    await alice.engine.channels.receive(S);
    expect(await alice.engine.people.waiting(S, { members: [A, B, C, D] })).toEqual([]);
    expect((await alice.engine.channels.admit(S)).added).toEqual([dave.deviceId]);
    expect((await open(dave)).joined).toBe(true);
  });

  it("takes a press on a device that found whoever decided in the group when it came, and none once that person is let in there too", async () => {
    const { alice, bob, dave } = await decided();
    await open(dave);
    await bob.engine.channels.receive(S);
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
    expect((await bob.engine.people.waiting(S, { members: [A, B, C, D] })).map((a) => a.userId)).toEqual([D]);
    expect(await press(bob, D)).toEqual({ inside: true });
    expect((await open(dave)).joined).toBe(true);
    // Bob lets Alice in on his device as well, by her digits: from then on her decisions are carried out there
    await bob.engine.approvePerson(groupId(), A, (await bob.engine.applicant(groupId(), A))!.key);
    const eve = await stranger();
    const [shown] = await alice.engine.people.waiting(S, { members: [eve.id] });
    await alice.engine.people.approve(S, eve.id, shown.key!);
    await alice.engine.people.tell(S, groupId());
    await open(eve);
    await bob.engine.channels.receive(S);
    expect((await bob.engine.channels.admit(S)).added).toEqual([eve.deviceId]);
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
    const { epoch, mark } = await carol.engine.untold(groupId());
    const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: D, key }], ts: Date.now() });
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

  it.each(["before", "after"])("is void once whoever signed it has a new identity: said %s that, from the device they gave up, which the server goes on serving", async (when) => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    await open(dave);
    const { key } = await dave.engine.ownIdentity();
    const decides = async () => {
      const { epoch, mark } = await bob.engine.untold(groupId());
      const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: D, key }], ts: Date.now() });
      const { signature } = await bob.engine.attest(groupId(), body);
      await bob.engine.send(groupId(), sealEnvelope(B, body, signature));
      await alice.engine.channels.receive(S);
    };
    if (when === "before") {
      await decides();
      expect(await alice.engine.applicant(groupId(), D)).toMatchObject({ may: true });
    }
    const [device, seat] = [rows().e2eeDevice.rows.find((d) => d.id === bob.deviceId)!, { ...rows().e2eeGroupMember.rows.find((m) => m.deviceId === bob.deviceId)! }];
    const fresh = await tab("bob", newBrowser());
    await fresh.open();
    await fresh.beginSetup();
    await fresh.completeSetup({ acknowledged: true });
    // Whoever holds the old device works with the server, which takes nothing from it
    device.revokedAt = null;
    if (!rows().e2eeGroupMember.rows.some((m) => m.deviceId === bob.deviceId)) rows().e2eeGroupMember.rows.push(seat as never);
    if (when === "after") {
      expect((await alice.engine.contact(B)).status).toBe("changed");
      await decides();
    }
    expect((await alice.engine.groups()).find((g) => g.groupId === groupId())!.devices).toContain(bob.deviceId);
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    // It was not even heard by a device that had read of the new identity by then
    if (when === "after") expect((await meta(alice)).groups[groupId()].people).not.toHaveProperty([D]);
    expect(await press(alice, D)).toEqual({ inside: true });
  });

  it("counts for the server it names and no other, though it was said in this one's group", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    const key = (await dave.engine.ownIdentity()).key;
    const { epoch, mark } = await bob.engine.untold(groupId());
    // Bob was let in on Alice's device, so his word counts there: the same one for this server does
    for (const [server, carried] of [[S2, false], [S, true]] as const) {
      const body = encodeBody({ k: "admit", server, epoch, mark, people: [{ user: D, key }], ts: Date.now() });
      const { signature } = await bob.engine.attest(groupId(), body);
      await bob.engine.send(groupId(), sealEnvelope(B, body, signature));
      await alice.engine.channels.receive(S);
      const added = alice.engine.addDevices(groupId(), D);
      if (carried) await expect(added).resolves.toMatchObject({ added: [dave.deviceId] });
      else await expect(added).rejects.toMatchObject({ name: "NotApprovedError" });
    }
  });

  it("lapses when nobody has carried it out in time", async () => {
    const { alice, dave } = await decided();
    clock = (APPROVAL_DAYS * 24 + 1) * 3_600_000;
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    clock = (APPROVAL_DAYS * 24 - 1) * 3_600_000;
    await expect(alice.engine.addDevices(groupId(), D)).resolves.toMatchObject({ added: [dave.deviceId] });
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
    const { epoch, mark } = await alice.engine.untold(groupId());
    const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: D, key }], ts: Date.now() });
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
  it("enters with a further device on their own signed list, without a press, from the device that let them in", async () => {
    const { alice, bob, carol } = await world();
    const laptop = await further(carol);
    await open(laptop);
    // Bob found Carol in the group when he came, and has only the word of others for her: his device asks
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
    expect((await bob.engine.people.waiting(S, { members: [A, B, C] })).map((a) => [a.userId, a.kind])).toEqual([[C, "device"]]);
    expect(await alice.engine.people.waiting(S, { members: [A, B, C] })).toEqual([]);
    expect((await alice.engine.channels.admit(S)).added).toEqual([laptop.deviceId]);
    expect((await open(laptop)).joined).toBe(true);
    await say(alice, "to both");
    expect(await reads(laptop)).toEqual(["to both"]);
    // One press of Bob's for her is enough for the next one
    await bob.engine.channels.receive(S);
    await bob.engine.approvePerson(groupId(), C, (await bob.engine.applicant(groupId(), C))!.key);
    const tablet = await further(carol);
    await open(tablet);
    expect((await bob.engine.channels.admit(S)).added).toEqual([tablet.deviceId]);
    expect((await alice.engine.people.inside(S)).people.find((p) => p.userId === C)?.devices).toBe(2);
  });

  it.each([true, false])("enters with a further device from the owner's device too, where a moderator's brought them in and said which device is theirs: %s", async (said) => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    await press(bob, D);
    if (!said) {
      // The word that followed the commit is kept from the owner's device: it has a decision, and a device that only Dave's own list calls his
      const epoch = Number(rows().e2eeGroup.rows.find((g) => g.id === groupId())!.epoch);
      const kept = rows().e2eeMessage.rows.filter((m) => m.groupId === groupId() && Number(m.epoch) === epoch);
      expect(kept.length).toBeGreaterThan(0);
      rows().e2eeMessage.rows = rows().e2eeMessage.rows.filter((m) => !kept.includes(m));
    }
    await alice.engine.channels.receive(S);
    expect((await alice.engine.people.inside(S)).people.find((p) => p.userId === D)).toMatchObject({ state: "known" });
    // The device he came in with goes, and with it whatever kept him in on a device that was not told
    const laptop = await further(dave);
    await open(laptop);
    expect((await bob.engine.channels.admit(S)).added).toEqual([laptop.deviceId]);
    if (!said) rows().e2eeMessage.rows = rows().e2eeMessage.rows.filter((m) => m.groupId !== groupId() || Number(m.epoch) < Number(rows().e2eeGroup.rows.find((g) => g.id === groupId())!.epoch));
    await laptop.engine.revokeDevice(dave.deviceId);
    await bob.engine.applyRemovals(groupId());
    await alice.engine.channels.receive(S);
    const tablet = await further(laptop);
    await open(tablet);
    expect((await alice.engine.channels.admit(S)).added).toEqual(said ? [tablet.deviceId] : []);
    if (said) return;
    // It costs a press, and no more than that
    expect((await alice.engine.people.waiting(S, { members: [D] })).map((a) => a.userId)).toEqual([D]);
    await press(alice, D);
    expect((await open(tablet)).joined).toBe(true);
  });

  it("does not bring a stranger in by a claim on one of their devices", async () => {
    // This moderator's device found the others there: it has only the server's word for whose a leaf is, which gives Carol's to Dave
    says("alice", "OWNER");
    says("bob", "MODERATOR");
    says("carol");
    says("dave");
    const [alice, bob, carol, dave] = [await person("alice"), await person("bob"), await person("carol"), await person("dave")];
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
    await bob.engine.approvePerson(groupId(), A, (await bob.engine.applicant(groupId(), A))!.key);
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
    for (const id of [B, C]) await press(alice, id);
    says("dave");
    expect((await open(alice, [A, B, C, D])).skipped).toEqual([D]);
    // What was decided about him went when he was off the list. That the device met him did not: it is asked about him, as one from before
    expect(await alice.engine.people.waiting(S, { members: [A, B, C, D] })).toMatchObject([{ userId: D, kind: "member", before: true }]);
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

  it("is somebody nobody let in, once a moderator who works with the server adds them again: their further devices follow nobody in", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    await open(dave);
    const second = await further(dave);
    const third = await further(second);
    // He takes the device he was in with off his own list before he is removed, so his log says that it was his once
    unsays("dave");
    await second.engine.revokeDevice(dave.deviceId);
    for (const who of ["dave", "alice", "bob"] as const) says(who, "GUEST", S2);
    await alice.engine.applyRemovals(groupId());
    await bob.engine.channels.receive(S);
    says("dave");
    obedient(bob);
    expect((await bob.engine.addDevices(groupId(), D, [second.deviceId])).added).toEqual([second.deviceId]);
    await alice.engine.receive(groupId());
    expect((await alice.engine.people.inside(S)).people.find((p) => p.userId === D)).toMatchObject({ state: "unapproved" });
    await expect(alice.engine.addDevices(groupId(), D, [third.deviceId])).rejects.toMatchObject({ name: "NotApprovedError" });
  });

  it("does not come in on an approval from before, on the device that removed them or on another that is told nothing of it", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    const [shown] = await alice.engine.people.waiting(S, { members: [D] });
    await alice.engine.people.approve(S, D, shown.key!);
    // Bob has let Alice in on his device, so that her decisions count there
    await bob.engine.approvePerson(groupId(), A, (await bob.engine.applicant(groupId(), A))!.key);
    await alice.engine.people.tell(S, groupId());
    await bob.engine.receive(groupId());
    const signed = (await bob.engine.held(groupId())).map((m) => m.plaintext!).filter((p) => str(p)!.includes(D));
    expect(signed).toHaveLength(1);
    expect(await bob.engine.applicant(groupId(), D)).toMatchObject({ may: true });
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
    // It is a conversation still, with Dave and with nobody else
    await expect(alice.engine.addDevices(made, B)).rejects.toMatchObject({ name: "NotApprovedError" });
    await alice.engine.dm.send("conv1", { text: "for the two of us" });
    expect(await opens(dave, "for the two of us", made)).toBe(true);
    void bob;
    expect(await opens(dave, "a secret", made)).toBe(false);
  });

  it("is refused when this device made it for a conversation, and was taken out there and let in again", async () => {
    const { alice } = await world();
    says("dave");
    const dave = await person("dave");
    const made = await conversation(alice, D);
    // Her laptop is in the conversation as well, and takes this device out and in
    const laptop = await further(alice);
    await alice.engine.dm.open("conv1", D);
    expect((await laptop.engine.joinWelcomesNow()).map((g) => g.groupId)).toContain(made);
    await laptop.engine.removeDevices(made, [alice.deviceId]);
    await alice.engine.receive(made);
    expect((await alice.engine.groups()).find((g) => g.groupId === made)).toMatchObject({ removed: true });
    await laptop.engine.addDevices(made, A);
    // The server calls it the server's by the time the welcome is taken
    name(made);
    expect((await alice.engine.joinWelcomesNow()).find((g) => g.groupId === made)).toMatchObject({ removed: false, serverId: null });
    await expect(open(alice, [A, B, C, D])).rejects.toThrow(/group of another server/);
    await expect(alice.engine.voiceKey(made, LOUNGE)).rejects.toThrow(/whole server/);
    expect(await alice.engine.belongsTo(made, S)).toBe(false);
    await expect(say(alice, "a secret")).rejects.toThrow();
    expect(await opens(dave, "a secret", made)).toBe(false);
    // It is their conversation still
    await alice.engine.dm.send("conv1", { text: "for the two of us" });
    expect(await opens(dave, "for the two of us", made)).toBe(true);
  });

  it("is no server's either by a signed word of the other person, before this device opens the conversation again after it was let back in", async () => {
    const { alice } = await world();
    says("dave");
    const dave = await person("dave");
    const made = await conversation(alice, D);
    const laptop = await further(alice);
    await alice.engine.dm.open("conv1", D);
    await laptop.engine.joinWelcomesNow();
    await laptop.engine.removeDevices(made, [alice.deviceId]);
    await alice.engine.receive(made);
    await laptop.engine.addDevices(made, A);
    await alice.engine.joinWelcomesNow();
    await dave.engine.joinWelcomesNow();
    await dave.engine.receive(made);
    // The server calls the group the server's and Dave its owner, and he signs that it is
    lies = (_, path, method, answer) => (method === "GET" && path === `/groups/${made}` && answer.status === 200 ? { status: 200, data: { ...(answer.data as object), serverId: S, admins: [D] } } : undefined);
    const { epoch, mark } = await dave.engine.untold(made);
    const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: D, key: (await dave.engine.ownIdentity()).key }], ts: Date.now() });
    const { signature } = await dave.engine.attest(made, body);
    await dave.engine.send(made, sealEnvelope(D, body, signature));
    expect((await alice.engine.receive(made)).some((m) => str(m.plaintext)?.includes('"k":"admit"'))).toBe(true);
    expect(await alice.engine.belongsTo(made, S)).toBe(false);
    await expect(alice.engine.voiceKey(made, LOUNGE)).rejects.toThrow(/whole server/);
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
    // The conversation gets a group of its own, if the server takes one, and the server's group nobody
    const opened = await bob.engine.dm.open("conv1", D);
    expect(opened.joined && opened.groupId === real).toBe(false);
    lies = null;
    await alice.engine.receive(real);
    expect(await holds(alice)).toEqual([A, B, C]);
    expect(await opens(dave, "a secret", real)).toBe(false);
  });
});

describe("a restart of the group", () => {
  it("takes nobody along by itself: the owner is shown who was in it, with their keys, and lets in exactly those", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    const short = new Map<string, string>();
    for (const p of [bob, carol]) short.set(p.id, await p.engine.people.mine());
    close();
    expect(await open(alice, [A, B, C, D])).toMatchObject({ made: true, skipped: [B, C, D] });
    expect(await holds(alice)).toEqual([A]);
    const asked = await alice.engine.people.waiting(S, { members: [A, B, C, D] });
    expect(asked.map((a) => [a.userId, a.kind, !!a.before])).toEqual([[B, "member", true], [C, "member", true], [D, "member", false]]);
    for (const a of asked.filter((x) => x.before)) {
      expect(a.short).toBe(short.get(a.userId));
      await alice.engine.people.approve(S, a.userId, a.key!);
      expect(await alice.engine.people.carryOut(S, a.userId)).toEqual({ inside: true });
    }
    for (const p of [bob, carol]) {
      expect((await open(p)).joined).toBe(true);
      await p.engine.channels.receive(S);
    }
    await say(carol, "here again");
    expect(await opens(bob, "here again")).toBe(true);
    expect((await open(dave)).joined).toBe(false);
    expect(await reads(dave)).toEqual([]);
  });

  it("is followed by a press for each of those that were shown: a person whose identity is another by then stays out, and the others come in", async () => {
    const { alice, bob, carol } = await world();
    close();
    await open(alice, [A, B, C]);
    const shown = (await alice.engine.people.waiting(S, { members: [A, B, C] })).map(({ userId, key }) => ({ userId, key: key! }));
    expect(shown.map((p) => p.userId)).toEqual([B, C]);
    const fresh = await tab("carol", newBrowser());
    await fresh.open();
    await fresh.beginSetup();
    await fresh.completeSetup({ acknowledged: true });
    const lets = async (p: { userId: string; key: string | null }) => {
      await alice.engine.people.approve(S, p.userId, p.key!);
      return alice.engine.people.carryOut(S, p.userId);
    };
    await expect(lets(shown[1])).rejects.toMatchObject({ name: "KeyChangedError" });
    expect(await lets(shown[0])).toEqual({ inside: true });
    expect(await holds(alice)).toEqual([A, B]);
    expect((await open(bob)).joined).toBe(true);
    const left = await alice.engine.people.waiting(S, { members: [A, B, C] });
    expect(left).toMatchObject([{ userId: C, changed: true, short: await fresh.people.mine() }]);
    expect(await lets(left[0])).toEqual({ inside: true });
    void carol;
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
    await alice.engine.channels.receive(S);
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
    // A further device of his, which the devices that let him in would add while he is in
    const second = await further(dave);
    close();
    await open(alice, [A, B, C, D]);
    for (const id of [B, C, D]) await press(alice, id);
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
    // He sits in that one still, let in by a press of Alice's: it lets no further device of his in
    await second.engine.requestJoin(first);
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    await expect(alice.engine.addDevices(first, D)).rejects.toMatchObject({ name: "NotApprovedError" });
  });

  it("undone by the server has nobody's further device let in there on what the owner's device remembers of them", async () => {
    const { alice, carol } = await world();
    const first = groupId();
    close();
    await open(alice, [A, B, C]);
    for (const id of [B, C]) await press(alice, id);
    name(first);
    expect((await open(alice, [A, B, C])).groupId).toBe(first);
    const laptop = await further(carol);
    await laptop.engine.requestJoin(first);
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    expect((await alice.engine.people.waiting(S, { members: [A, B, C] })).map((x) => [x.userId, x.kind])).toEqual([[C, "device"]]);
    expect(await press(alice, C)).toEqual({ inside: true });
    expect((await open(laptop)).joined).toBe(true);
  });

  it("gets nothing of what waited either, while the server gives no answer about who is in it", async () => {
    const { alice, bob, carol } = await world();
    const mallory = await takeover([alice, bob, carol]);
    const next = groupId();
    await carol.engine.joinWelcomesNow();
    // Whose the devices are is a question the server fails on from the start. A removal is owed and its commit is not taken, so the message waits
    lies = (who, path, method, answer) => {
      if (who !== "carol") return;
      if (path.startsWith("/users/")) return { status: 500, data: { error: "Internal error" } };
      if (method === "GET" && path === `/groups/${next}`) return { status: 200, data: { ...(answer.data as object), pendingRemovals: [{ deviceId: bob.deviceId, userId: B }] } };
      if (method === "POST" && path === `/groups/${next}/commits`) return { status: 429, data: { error: "Too many commits" } };
    };
    expect(await carol.engine.send(next, bytes("a secret"))).toMatchObject({ queued: true });
    // Nothing is owed now
    lies = (who, path) => (who === "carol" && path.startsWith("/users/") ? { status: 500, data: { error: "Internal error" } } : undefined);
    await carol.engine.receive(next).catch(() => undefined);
    lies = null;
    expect(rows().e2eeMessage.rows.filter((m) => m.groupId === next)).toEqual([]);
    void mallory;
  });

  /** `by` says that somebody was let in, in signed words that go out whatever their device makes of the group. */
  async function vouch(by: Person, user: string, key: string) {
    const { epoch, mark } = await by.engine.untold(groupId());
    const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user, key }], ts: Date.now() });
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
    // Carol is in it before Bob and has read of him, so his device knows her there and her word is of his time: it fails on her role alone
    const mallory = await takeover([alice, carol, bob]);
    for (const p of [alice, bob, carol]) await open(p, [A, B, C]);
    await carol.engine.receive(groupId());
    await vouch(carol, D, (await mallory.engine.ownIdentity()).key);
    await bob.engine.receive(groupId());
    await saysNothing(bob);
    await vouch(alice, D, (await mallory.engine.ownIdentity()).key);
    await bob.engine.receive(groupId());
    await say(bob, "the owner says who that is");
    expect(await opens(alice, "the owner says who that is")).toBe(true);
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
    await bob.engine.approvePerson(groupId(), A, (await bob.engine.applicant(groupId(), A))!.key);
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
    await bob.engine.people.tell(S, groupId());
    await carol.engine.channels.receive(S);
    expect((await carol.engine.people.inside(S)).people.every((p) => p.state === "known")).toBe(true);
  });
});

describe("somebody whom a device of the version before let in", () => {
  it("is no more than found there on a moderator's device that came later, and what that one says makes them no more on the owner's", async () => {
    const { alice, bob } = await world();
    says("dave");
    await person("dave");
    obedient(bob);
    await bob.engine.addDevices(groupId(), D);
    const eve = await stranger();
    rows().member.rows.find((m) => m.userId === eve.id)!.role = "MODERATOR";
    await press(alice, eve.id);
    expect((await open(eve)).joined).toBe(true);
    await eve.engine.channels.receive(S);
    const laptop = await further(eve);
    await laptop.engine.requestJoin(groupId());
    expect((await eve.engine.channels.admit(S)).added).toEqual([laptop.deviceId]);
    await eve.engine.people.tell(S, groupId());
    // The word came, and names those Eve's device could add itself
    const words = (await alice.engine.receive(groupId())).map((m) => str(m.plaintext) ?? "").filter((w) => w.includes('"k":"admit"') && w.includes("u-eve"));
    expect(words.length).toBeGreaterThan(0);
    expect((await alice.engine.people.inside(S)).people.find((p) => p.userId === D)).toMatchObject({ state: "unapproved" });
    expect(await alice.engine.applicant(groupId(), D)).toMatchObject({ may: false });
  });
});

describe("what a device remembers of a server, and what a server says a group is", () => {
  const lieAbout = (id: string, change: (data: Record<string, unknown>) => Record<string, unknown>, only?: Who) => {
    lies = (who, path, method, answer) => ((!only || who === only) && method === "GET" && path === `/groups/${id}` && answer.status === 200 ? { status: 200, data: { ...(answer.data as object), ...change(answer.data as Record<string, unknown>) } } : undefined);
  };
  /** The server has `by` take a device of its own person out, by calling it owed a removal. */
  async function evict(by: Person, device: Person) {
    lieAbout(groupId(), () => ({ pendingRemovals: [{ deviceId: device.deviceId, userId: device.id }] }), by.who);
    expect((await by.engine.applyRemovals(groupId())).removed).toEqual([device.deviceId]);
    lies = null;
  }

  it("lets nobody back who was removed while the owner's other device was out of the group and welcomed again", async () => {
    const { alice, bob, carol } = await world();
    const laptop = await further(alice);
    await open(laptop);
    await open(alice, [A, B, C]);
    const dave = await withDave(alice, [bob, carol]);
    expect((await open(laptop)).joined).toBe(true);
    await laptop.engine.channels.receive(S);
    // The laptop has it from the owner's own device that he is in
    expect((await laptop.engine.applicant(groupId(), D))!.may).toBe(true);
    await say(alice, "while he is in");
    expect(await opens(dave, "while he is in")).toBe(true);
    await alice.engine.people.putOut(S, D);
    await evict(alice, laptop);
    await open(alice, [A, B, C]);
    await alice.engine.channels.receive(S);

    expect(await open(laptop, [A, B, C, D])).toMatchObject({ joined: true, skipped: [D] });
    await expect(laptop.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    // It may be suggested, as somebody the device met, and is not let in
    expect(await laptop.engine.people.waiting(S, { members: [A, B, C, D] })).toMatchObject([{ userId: D, before: true }]);
    await laptop.engine.people.tell(S, groupId());
    await alice.engine.channels.receive(S);
    expect(await holds(alice)).toEqual([A, B, C]);
    await say(alice, "after his removal");
    expect(await opens(carol, "after his removal")).toBe(true);
    expect(await opens(dave, "after his removal")).toBe(false);
  });

  it("lets nobody into the real group whom a made-up one had said was in", async () => {
    says("alice", "OWNER");
    says("bob");
    const [alice, bob] = [await person("alice"), await person("bob")];
    await open(alice);
    await press(alice, B);
    const real = groupId();
    const kept = rows().e2eeWelcome.rows.filter((w) => w.deviceId === bob.deviceId);
    rows().e2eeWelcome.rows = rows().e2eeWelcome.rows.filter((w) => w.deviceId !== bob.deviceId);
    const mallory = await takeover([bob]);
    expect((await open(bob)).joined).toBe(true);
    const fake = groupId();
    // Dave says in signed words that he is in, as the owner the server calls him there
    const { epoch, mark } = await mallory.engine.untold(fake);
    const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: D, key: (await mallory.engine.ownIdentity()).key }], ts: Date.now() });
    const { signature } = await mallory.engine.attest(fake, body);
    await mallory.engine.send(fake, sealEnvelope(D, body, signature));
    await bob.engine.channels.receive(S);
    name(real);
    rows().e2eeWelcome.rows.push(...kept);
    roleOf("bob", "MODERATOR");
    roleOf("dave", "GUEST");
    expect(await open(bob, [A, B, D])).toMatchObject({ joined: true, groupId: real });
    await bob.engine.channels.receive(S).catch(() => undefined);
    await expect(bob.engine.addDevices(real, D)).rejects.toMatchObject({ name: "NotApprovedError" });
    await alice.engine.channels.receive(S);
    expect(await holds(alice)).toEqual([A, B]);
    await say(alice, "real words");
    expect(await opens(bob, "real words", real)).toBe(true);
    expect(await opens(mallory, "real words", real)).toBe(false);
  });

  it("has nobody let into a server's group from the screen of another server, whose name the server gave it", async () => {
    for (const withheld of [false, true]) {
      db.current = createFakeE2eeDb();
      says("alice", "OWNER");
      says("bob");
      says("bob", "OWNER", S2);
      says("dave", "GUEST", S2);
      const [alice, bob, dave] = [await person("alice"), await person("bob"), await person("dave")];
      await open(bob, undefined, S2);
      await press(bob, D, S2);
      await open(alice);
      await press(alice, B);
      const one = groupId();
      roleOf("bob", "MODERATOR");
      says("dave");
      lies = (who, path, method, answer) => {
        if (who !== "bob") return;
        if (method === "GET" && path === `/groups/${one}`) return { status: 200, data: { ...(answer.data as object), serverId: S2 } };
        if (path.startsWith(`/servers/${S2}/groups`)) return { status: 200, data: { groups: [{ groupId: one, channelId: null, epoch: 0 }], restarted: [] } };
        // Alice's signed word on whose group it is does not reach him
        if (withheld && method === "GET" && path === `/groups/${one}/messages`) return { status: 200, data: { ...(answer.data as object), messages: [], hasMore: false } };
      };
      if (withheld) {
        expect(await open(bob, [B, D], S2)).toMatchObject({ skipped: [D], unnamed: true });
        // Nor can he be asked about anybody: he would decide for the one server and let them into the other
        expect(await bob.engine.people.waiting(S2, { members: [B, D] })).toEqual([]);
        await expect(bob.engine.people.approve(S2, D, (await dave.engine.ownIdentity()).key)).rejects.toMatchObject({ name: "NotApprovedError" });
        // Not even his own further devices go into a group whose server he has only the server's word for
        await expect(bob.engine.addDevices(one, B)).rejects.toMatchObject({ name: "NotApprovedError" });
      } else await expect(open(bob, [B, D], S2)).rejects.toThrow(/group of another server/);
      await expect(bob.engine.addDevices(one, D)).rejects.toMatchObject({ name: "NotApprovedError" });
      const before = stored(one);
      if (!withheld) {
        // What he writes to the one server goes to nobody of the other
        await expect(bob.engine.channels.send(S2, GENERAL, { text: "for S2" })).resolves.toBeTruthy();
        expect(stored(one)).toBe(before);
        await expect(bob.engine.voiceKey(one, LOUNGE, S2)).rejects.toThrow(/another server/);
      }
      lies = null;
      await alice.engine.channels.receive(S);
      expect(await holds(alice)).toEqual([A, B]);
      await dave.engine.joinWelcomesNow();
      await say(alice, "for S only");
      expect(await opens(bob, "for S only", one)).toBe(true);
      expect(await opens(dave, "for S only", one)).toBe(false);
    }
  });

  it("sends nothing of what waited for one server to a group that a member's word then shows to be another's", async () => {
    says("alice", "OWNER");
    says("bob");
    says("bob", "OWNER", S2);
    const [alice, bob] = [await person("alice"), await person("bob")];
    await open(alice);
    await press(alice, B);
    const one = groupId();
    /** The server calls the group S2's to Bob. At first it keeps the word on whose it is, and takes no commit for a removal it calls owed. */
    const calls = (atFirst: boolean) => {
      lies = (who, path, method, answer) => {
        if (who !== "bob") return;
        if (method === "GET" && path === `/groups/${one}`) return { status: 200, data: { ...(answer.data as object), serverId: S2, ...(atFirst && { pendingRemovals: [{ deviceId: alice.deviceId, userId: A }] }) } };
        if (path.startsWith(`/servers/${S2}/groups`)) return { status: 200, data: { groups: [{ groupId: one, channelId: null, epoch: 0 }], restarted: [] } };
        if (atFirst && method === "POST" && path === `/groups/${one}/commits`) return { status: 429, data: { error: "Too many commits" } };
        if (atFirst && method === "GET" && path === `/groups/${one}/messages`) return { status: 200, data: { ...(answer.data as object), messages: [], hasMore: false } };
      };
    };
    calls(true);
    expect((await open(bob, undefined, S2)).joined).toBe(true);
    expect((await bob.engine.channels.send(S2, GENERAL, { text: "for S2" })).queued).toBe(true);
    const before = stored(one);
    calls(false);
    // The word comes in while he sends the next one
    await expect(bob.engine.channels.send(S2, GENERAL, { text: "for S2 too" })).rejects.toThrow(/another server/);
    await bob.engine.receive(one);
    expect(await bob.engine.waiting(one)).toEqual([]);
    expect(stored(one)).toBe(before);
    expect(await opens(alice, "for S2", one)).toBe(false);
    lies = null;
    await open(bob);
    await say(bob, "for S");
    expect(await opens(alice, "for S", one)).toBe(true);
  });

  it("keeps the first signed word on whose group it is: a member who works with the server cannot say later that it is another's", async () => {
    const { alice, bob, carol } = await world();
    expect(await bob.engine.boundTo(groupId())).toBe(true);
    roleOf("carol", "MODERATOR");
    const { epoch, mark } = await carol.engine.untold(groupId());
    const body = encodeBody({ k: "admit", server: S2, epoch, mark, people: [{ user: C, key: (await carol.engine.ownIdentity()).key }], ts: Date.now() });
    const { signature } = await carol.engine.attest(groupId(), body);
    await carol.engine.send(groupId(), sealEnvelope(C, body, signature));
    for (const p of [alice, bob]) {
      await p.engine.receive(groupId());
      expect(await p.engine.belongsTo(groupId(), S2)).toBe(false);
      expect(await p.engine.belongsTo(groupId(), S)).toBe(true);
      expect(await p.engine.boundTo(groupId())).toBe(true);
    }
    await say(bob, "still S's");
    expect(await opens(alice, "still S's")).toBe(true);
  });

  it("holds the people of a group against those it met in the server that a member then signs the group is of", async () => {
    const { carol } = await world();
    // Dave has a server of his own with Carol in it, and his device adds her and says nothing of whose the group is
    says("dave", "OWNER", S2);
    says("carol", "GUEST", S2);
    const dave = await person("dave");
    await open(dave, undefined, S2);
    const theirs = groupId(S2);
    obedient(dave);
    await dave.engine.addDevices(theirs, C);
    expect(await open(carol, undefined, S2)).toMatchObject({ joined: true, unnamed: true });
    await expect(carol.engine.send(theirs, bytes("for Dave's server"))).resolves.not.toHaveProperty("queued");
    // Then he signs that it is the other server's, whose people her device knows, and he is none of them
    const { epoch, mark } = await dave.engine.untold(theirs);
    const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: D, key: (await dave.engine.ownIdentity()).key }], ts: Date.now() });
    const { signature } = await dave.engine.attest(theirs, body);
    await dave.engine.send(theirs, sealEnvelope(D, body, signature));
    await carol.engine.receive(theirs);
    expect(await carol.engine.belongsTo(theirs, S)).toBe(true);
    await expect(carol.engine.send(theirs, bytes("a secret"))).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
    expect(await opens(dave, "for Dave's server", theirs)).toBe(true);
    expect(await opens(dave, "a secret", theirs)).toBe(false);
  });

  it("keeps the first server of a group when the device is welcomed into it again under another name", async () => {
    const { alice } = await world();
    const laptop = await further(alice);
    await open(laptop);
    await open(alice, [A, B, C]);
    expect((await open(laptop)).joined).toBe(true);
    await laptop.engine.channels.receive(S);
    await evict(alice, laptop);
    await laptop.engine.requestJoin(groupId());
    await open(alice, [A, B, C]);
    lieAbout(groupId(), () => ({ serverId: S2 }));
    await laptop.engine.joinWelcomesNow();
    lies = null;
    expect(await laptop.engine.belongsTo(groupId(), S2)).toBe(false);
    expect(await laptop.engine.belongsTo(groupId(), S)).toBe(true);
    // And until a member has signed for it again in there, the device adds nobody
    expect(await laptop.engine.boundTo(groupId())).toBe(false);
    await laptop.engine.channels.receive(S);
    expect(await laptop.engine.boundTo(groupId())).toBe(true);
  });

  it("takes no old welcome: it would put the device back to when somebody who was removed was in the group", async () => {
    const { alice, bob, carol } = await world();
    const dave = await withDave(alice, [bob, carol]);
    const laptop = await further(alice);
    await laptop.engine.requestJoin(groupId());
    await alice.engine.channels.admit(S);
    // The server keeps this welcome
    const old = rows().e2eeWelcome.rows.filter((w) => w.deviceId === laptop.deviceId);
    expect(old).toHaveLength(1);
    rows().e2eeWelcome.rows = rows().e2eeWelcome.rows.filter((w) => w.deviceId !== laptop.deviceId);
    await alice.engine.people.putOut(S, D);
    await evict(alice, laptop);
    await laptop.engine.requestJoin(groupId());
    expect((await alice.engine.channels.admit(S)).added).toEqual([laptop.deviceId]);
    expect((await open(laptop)).joined).toBe(true);
    await laptop.engine.channels.receive(S);
    const at = async () => (await laptop.engine.groups()).find((g) => g.groupId === groupId())!;
    const reached = (await at()).epoch;
    // It is told that it is out, and then given the old one, as if it were new
    lies = (who, path) => (who === "alice" && path.startsWith(`/groups/${groupId()}`) ? { status: 404, data: { error: "Group not found" } } : undefined);
    await laptop.engine.receive(groupId());
    expect((await at()).removed).toBe(true);
    lies = null;
    rows().e2eeWelcome.rows.push({ ...old[0], epoch: BigInt(reached + 5) });
    await laptop.engine.joinWelcomesNow();
    expect(await at()).toMatchObject({ removed: true });
    await expect(say(laptop, "a secret")).rejects.toThrow();
    // The state it had is whole: a new welcome takes it in
    await evict(alice, laptop);
    await laptop.engine.requestJoin(groupId());
    await alice.engine.channels.admit(S);
    expect((await open(laptop)).joined).toBe(true);
    await say(laptop, "and back");
    expect(await opens(carol, "and back")).toBe(true);
    expect(await opens(dave, "and back")).toBe(false);
  });

  it("asks an owner again after a restart about somebody a moderator removed, whose removal the server kept from the owner", async () => {
    const { alice, bob, carol } = await world();
    const dave = await withDave(alice, [bob, carol]);
    await bob.engine.people.putOut(S, D);
    const old = groupId();
    close();
    lies = (who, path, method) => (who === "alice" && method === "GET" && path.startsWith(`/groups/${old}/commits`) ? { status: 200, data: { commits: [], hasMore: false } } : undefined);
    expect(await open(alice, [A, B, C, D])).toMatchObject({ made: true, skipped: [B, C, D] });
    lies = null;
    expect(await holds(alice)).toEqual([A]);
    // He is on the list she is shown, by name and key; she lets in the others
    expect((await alice.engine.people.waiting(S, { members: [A, B, C, D] })).map((a) => a.userId)).toEqual([B, C, D]);
    for (const id of [B, C]) await press(alice, id);
    await open(dave);
    await open(bob);
    await say(alice, "new group");
    expect(await opens(bob, "new group")).toBe(true);
    expect(await opens(dave, "new group")).toBe(false);
  });
});

describe("the owner, on the device of a moderator who came after them", () => {
  const asks = async (p: Person, members = [A, B, C, D]) => (await p.engine.people.waiting(S, { members, owner: A })).filter((a) => a.kind === "owner");

  it("is shown with their identity until the moderator confirms it; what they approve, before that and after, is carried out only then", async () => {
    const { alice, bob } = await world();
    expect(await asks(bob)).toMatchObject([{ userId: A, short: await alice.engine.people.mine(), changed: false }]);
    // What Alice decides stands on her device and is said to the group, and her page goes
    const decides = async (whom: Person) => {
      const [shown] = await alice.engine.people.waiting(S, { members: [whom.id] });
      await alice.engine.people.approve(S, whom.id, shown.key!);
      await alice.engine.people.tell(S, groupId());
      await open(whom);
      await bob.engine.channels.receive(S);
    };
    says("dave");
    const dave = await person("dave");
    await decides(dave);
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
    expect((await open(bob, [A, B, C, D])).skipped).toEqual([D]);
    // He can let him in himself all the while
    expect((await bob.engine.people.waiting(S, { members: [A, B, C, D], owner: A })).map((a) => [a.userId, a.kind])).toEqual([[D, "member"], [A, "owner"]]);

    const [owner] = await asks(bob);
    await bob.engine.people.approve(S, owner.userId, owner.key!);
    expect((await bob.engine.channels.admit(S)).added).toEqual([dave.deviceId]);
    expect(await asks(bob)).toEqual([]);
    const eve = await stranger();
    await decides(eve);
    expect((await bob.engine.channels.admit(S)).added).toEqual([eve.deviceId]);
  });

  it("is asked about again with another identity, and in another group", async () => {
    const { alice, bob, carol } = await world();
    const [owner] = await asks(bob);
    await bob.engine.people.approve(S, A, owner.key!);
    expect(await asks(bob)).toEqual([]);
    says("dave");
    const dave = await person("dave");
    const refuses = async () => {
      await bob.engine.channels.receive(S);
      await expect(bob.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    };
    // A restart: the same owner with the same identity, who makes the new group and lets Bob in
    close();
    await open(alice, [A, B, C]);
    for (const id of [B, C, D]) {
      const [shown] = await alice.engine.people.waiting(S, { members: [id] });
      await alice.engine.people.approve(S, id, shown.key!);
      if (id !== D) await alice.engine.people.carryOut(S, id);
    }
    await open(bob);
    await alice.engine.people.tell(S, groupId());
    await refuses();
    expect(await asks(bob)).toMatchObject([{ userId: A, key: owner.key }]);
    await bob.engine.people.approve(S, A, owner.key!);
    expect((await bob.engine.applicant(groupId(), D))!.may).toBe(true);

    // And the owner starts over with a new identity, which Bob's device takes in as a contact's changed key and no more
    const fresh = { ...alice, browser: newBrowser() };
    fresh.engine = await tab("alice", fresh.browser);
    await fresh.engine.open();
    await fresh.engine.beginSetup();
    Object.assign(fresh, await fresh.engine.completeSetup({ acknowledged: true }));
    await bob.engine.forgetKeys();
    await bob.engine.acceptKeyChange(A, (await bob.engine.contact(A)).identityKey);
    await refuses();
    await expect(bob.engine.people.approve(S, A, owner.key!)).rejects.toMatchObject({ name: "KeyChangedError" });
    await bob.engine.applyRemovals(groupId());
    await open(fresh);
    const [again] = await bob.engine.people.waiting(S, { members: [A], owner: A });
    expect(again).toMatchObject({ userId: A, kind: "member", short: await fresh.engine.people.mine() });
    expect(again.key).not.toBe(owner.key);
    void carol;
    void dave;
  });

  it("has nobody let in on what an identity they have replaced said, once the moderator confirms the new one", async () => {
    const { alice, bob, carol } = await world();
    roleOf("carol", "MODERATOR");
    says("dave");
    await person("dave");
    const decides = async (owner: Person) => {
      const [shown] = await owner.engine.people.waiting(S, { members: [D] });
      await owner.engine.people.approve(S, D, shown.key!);
      await owner.engine.people.tell(S, groupId());
      await bob.engine.channels.receive(S);
    };
    await decides(alice);
    // She starts over, and it is Carol who lets the new identity in
    const fresh = { ...alice, browser: newBrowser() };
    fresh.engine = await tab("alice", fresh.browser);
    await fresh.engine.open();
    await fresh.engine.beginSetup();
    Object.assign(fresh, await fresh.engine.completeSetup({ acknowledged: true }));
    for (const p of [bob, carol]) await p.engine.forgetKeys();
    await carol.engine.applyRemovals(groupId());
    await open(fresh);
    expect(await press(carol, A)).toEqual({ inside: true });
    expect((await open(fresh)).joined).toBe(true);
    await bob.engine.acceptKeyChange(A, (await bob.engine.contact(A)).identityKey);
    await bob.engine.channels.receive(S);
    const [owner] = await asks(bob);
    expect(owner.key).toBe((await fresh.engine.ownIdentity()).key);
    await bob.engine.people.approve(S, A, owner.key!);
    expect((await bob.engine.applicant(groupId(), D))!.may).toBe(false);
    await expect(bob.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    // What she says with the identity he confirmed does count
    await decides(fresh);
    expect((await bob.engine.applicant(groupId(), D))!.may).toBe(true);
  });

  it("gains nothing by the server's word alone: a member it calls the owner lets nobody in, a device of their own neither", async () => {
    const { alice, bob, carol } = await world();
    roleOf("alice", "GUEST");
    roleOf("carol", "OWNER");
    const eve = await stranger();
    const { epoch, mark } = await carol.engine.untold(groupId());
    const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: C, key: (await carol.engine.ownIdentity()).key }, { user: eve.id, key: (await eve.engine.ownIdentity()).key }], ts: Date.now() });
    const { signature } = await carol.engine.attest(groupId(), body);
    await carol.engine.send(groupId(), sealEnvelope(C, body, signature));
    await bob.engine.channels.receive(S);
    const laptop = await further(carol);
    for (const p of [laptop, eve]) await open(p);
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
    // She is shown as the owner, with her own digits, which are not the ones the owner reads out
    const [shown] = await bob.engine.people.waiting(S, { members: [A, B, C], owner: C }).then((l) => l.filter((a) => a.kind === "owner"));
    expect(shown.short).toBe(await carol.engine.people.mine());
    expect(shown.short).not.toBe(await alice.engine.people.mine());
  });
});

describe("somebody let in with one device that they give up at once", () => {
  /** Dave is let in, starts over with a new identity before anybody else has read of it, and his only device is gone. */
  async function gone(told: boolean) {
    const w = await world();
    says("dave");
    const dave = await person("dave");
    if (!told) vi.spyOn(w.alice.engine.people, "tell").mockResolvedValue();
    expect(await press(w.alice, D)).toEqual({ inside: true });
    const fresh = await tab("dave", newBrowser());
    await fresh.open();
    await fresh.beginSetup();
    await fresh.completeSetup({ acknowledged: true });
    void dave;
    return w;
  }

  it("stops nobody from reading where the group was told that they were let in", async () => {
    const { carol } = await gone(true);
    await expect(carol.engine.receive(groupId())).resolves.toBeTruthy();
  });

  it("stops the others until the next change to the group where that word never came, as the changelog says", async () => {
    const { alice, carol } = await gone(false);
    await expect(carol.engine.receive(groupId())).rejects.toMatchObject({ name: "RefusedChangeError" });
    // Alice's next message takes the leaf out first, which is that change
    await say(alice, "and on");
    expect(await opens(carol, "and on")).toBe(true);
  });
});

describe("a removal the server does not let through", () => {
  it("holds this device's messages and its microphone, says so, and lets both go once it is through", async () => {
    const { alice, bob, carol } = await world();
    await say(alice, "while she is in");
    expect(await opens(carol, "while she is in")).toBe(true);
    const id = groupId();
    // The server takes no commit from her, as if she were a guest
    roleOf("alice", "GUEST");
    await expect(alice.engine.people.putOut(S, C)).rejects.toMatchObject({ status: 403 });
    const before = stored(id);
    expect((await alice.engine.channels.send(S, GENERAL, { text: "she is gone" })).queued).toBe(true);
    await alice.engine.channels.receive(S);
    expect(stored(id)).toBe(before);
    expect(await opens(carol, "she is gone")).toBe(false);
    expect(await alice.engine.voiceKey(id, LOUNGE)).toMatchObject({ blocked: "owed_removal" });
    expect((await alice.engine.people.inside(S)).removing).toBe(1);
    // The device is started again, and knows it still
    alice.engine = await tab("alice", alice.browser);
    await alice.engine.open();
    expect((await alice.engine.people.inside(S)).removing).toBe(1);
    roleOf("alice", "OWNER");
    await say(alice, "now she is");
    expect((await alice.engine.people.inside(S)).removing).toBe(0);
    expect(await alice.engine.voiceKey(id, LOUNGE)).not.toHaveProperty("blocked");
    for (const words of ["she is gone", "now she is"]) {
      expect(await opens(bob, words)).toBe(true);
      expect(await opens(carol, words)).toBe(false);
    }
  });

  it("is said again until the group has it, for somebody who had no device in it, and holds nothing back meanwhile", async () => {
    const { alice, bob } = await world();
    says("dave");
    await person("dave");
    const id = groupId();
    roleOf("alice", "GUEST");
    await expect(alice.engine.people.putOut(S, D)).rejects.toMatchObject({ status: 403 });
    await say(alice, "meanwhile");
    expect(await opens(bob, "meanwhile")).toBe(true);
    const at = async () => (await alice.engine.groups()).find((g) => g.groupId === id)!.epoch;
    const epoch = await at();
    roleOf("alice", "OWNER");
    await say(alice, "now");
    expect(await at()).toBe(epoch + 1);
    await say(alice, "and no more");
    expect(await at()).toBe(epoch + 1);
  });
});

describe("a guest's word for somebody a moderator's device added without a decision", () => {
  it("lets nobody in, though the owner let that guest in herself: a moderator's does", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    const second = await further(dave);
    obedient(bob);
    expect((await bob.engine.addDevices(groupId(), D, [dave.deviceId])).added).toEqual([dave.deviceId]);
    const vouches = async (by: Person) => {
      await by.engine.receive(groupId());
      const { epoch, mark } = await by.engine.untold(groupId());
      const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: D, key: (await dave.engine.ownIdentity()).key }], ts: Date.now() });
      const { signature } = await by.engine.attest(groupId(), body);
      await by.engine.send(groupId(), sealEnvelope(by.id, body, signature));
      await alice.engine.receive(groupId());
    };
    await vouches(carol);
    expect((await alice.engine.people.inside(S)).people.find((p) => p.userId === D)).toMatchObject({ state: "unapproved" });
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    await vouches(bob);
    expect((await alice.engine.addDevices(groupId(), D)).added).toEqual([second.deviceId]);
  });
});

describe("a removal that has not gone through", () => {
  it("is not undone by another moderator's approval, given without having heard of it", async () => {
    const { alice, bob } = await world();
    says("dave");
    await open(await person("dave"));
    roleOf("alice", "GUEST");
    await expect(alice.engine.people.putOut(S, D)).rejects.toMatchObject({ status: 403 });
    roleOf("alice", "OWNER");
    const [shown] = await bob.engine.people.waiting(S, { members: [A, B, C, D] });
    await bob.engine.people.approve(S, D, shown.key!);
    await bob.engine.people.tell(S, groupId());
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toMatchObject({ name: "NotApprovedError" });
    // Alice can change her mind: a press of her own takes the removal back
    expect(await press(alice, D)).toEqual({ inside: true });
  });
});

describe("a direct conversation the server names", () => {
  /** The owner's laptop is welcomed into the server's group, which the server calls one of no server and then the conversation with Dave. */
  async function passedOff(inIt: "nobody else" | "Bob") {
    says("alice", "OWNER");
    const alice = await person("alice");
    await open(alice);
    let bob: Person | null = null;
    if (inIt === "Bob") {
      says("bob");
      bob = await person("bob");
      await press(alice, B);
    }
    says("dave", "GUEST", S2);
    says("alice", "GUEST", S2);
    says("dave");
    const dave = await person("dave");
    const laptop = await further(alice);
    await laptop.engine.requestJoin(groupId());
    await alice.engine.channels.admit(S);
    rows().conversation.rows.push({ id: "conv1", userOneId: A, userTwoId: D, createdAt: new Date() });
    rows().e2eeDirect.rows.push({ conversationId: "conv1", groupId: groupId() });
    return { alice, bob, dave, laptop, real: groupId() };
  }

  it.each([false, true])("is not made of a group that holds only the owner's devices, with the word on whose it is kept back: %s", async (withheld) => {
    const { alice, dave, laptop, real } = await passedOff("nobody else");
    lies = (_, path, method, answer) => {
      if (method === "GET" && path === `/groups/${real}`) return { status: 200, data: { ...(answer.data as object), serverId: null } };
      if (withheld && method === "GET" && path === `/groups/${real}/messages`) return { status: 200, data: { ...(answer.data as object), messages: [], hasMore: false } };
    };
    const opened = await laptop.engine.dm.open("conv1", D);
    expect(opened.joined && opened.groupId === real).toBe(false);
    lies = null;
    await alice.engine.channels.receive(S);
    expect(await holds(alice)).toEqual([A]);
    await dave.engine.joinWelcomesNow();
    await say(alice, "own notes");
    expect(await opens(laptop, "own notes", real)).toBe(true);
    expect(await opens(dave, "own notes", real)).toBe(false);
  });

  it.each(["another conversation", "the person's own devices"])("is not made of a group this device made for %s", async (what) => {
    for (const who of ["alice", "bob", "dave"] as const) says(who, "GUEST", S2);
    const [alice, bob, dave] = [await person("alice"), await person("bob"), await person("dave")];
    const first = await conversation(alice, B);
    if (what !== "another conversation") await alice.engine.dm.syncDevices();
    const given = what === "another conversation" ? first : (rows().e2eeSelfGroup.rows.find((g) => g.userId === A)!.groupId as string);
    expect(typeof given).toBe("string");
    // To the server it is the conversation with Dave now and nothing else, so it takes his devices into it
    rows().e2eeDirect.rows = rows().e2eeDirect.rows.filter((d) => d.groupId !== given);
    rows().e2eeSelfGroup.rows = rows().e2eeSelfGroup.rows.filter((g) => g.groupId !== given);
    rows().conversation.rows.push({ id: "conv2", userOneId: A, userTwoId: D, createdAt: new Date() });
    rows().e2eeDirect.rows.push({ conversationId: "conv2", groupId: given });
    const opened = await alice.engine.dm.open("conv2", D).catch(() => null);
    expect(opened?.joined && opened.groupId === given).toBeFalsy();
    await alice.engine.dm.syncDevices();
    const devices = (await alice.engine.groups()).find((g) => g.groupId === given)!.devices;
    expect(devices).not.toContain(dave.deviceId);
    // The conversation it was made for goes on
    await alice.engine.dm.send("conv1", { text: "for Bob" });
    expect(await opens(bob, "for Bob", first)).toBe(true);
    expect(await opens(dave, "for Bob", first)).toBe(false);
  });

  it("is not made of one in which the other person claims somebody else's device on their list", async () => {
    const { alice, bob, dave, laptop, real } = await passedOff("Bob");
    const { issueCertificate } = await import("@/lib/e2ee/identity");
    const daves = await identityOf(dave);
    const api = new E2eeApi(routeFetch("dave"));
    const log = (await api.keyLog(D, 0)).entries;
    const own = (await new E2eeApi(routeFetch("alice")).userDevices(D)).find((d) => d.deviceId === dave.deviceId)!;
    const bobs = fromB64u((await meta(alice)).verified[bob!.deviceId].deviceKey);
    await api.appendKeyLog(log[0].hash, toB64u(await signLogEntry(daves, { kind: LOG_KIND.devices, userId: D, version: 2, at: Date.now(), devices: [{ deviceId: dave.deviceId, deviceKey: readFrames(readFrames(fromB64u(own.certificate))[0])[3] }, { deviceId: bob!.deviceId, deviceKey: bobs }] })));
    const claimed = toB64u(await issueCertificate(daves, { userId: D, deviceId: bob!.deviceId, deviceKey: bobs, issuedAt: Date.now() }));
    lies = (_, path, method, answer) => {
      if (method === "GET" && path === `/groups/${real}`) {
        const data = answer.data as { devices: { deviceId: string; userId: string }[] };
        return { status: 200, data: { ...data, serverId: null, devices: data.devices.map((d) => (d.deviceId === bob!.deviceId ? { ...d, userId: D } : d)) } };
      }
      if (method === "GET" && path === `/groups/${real}/messages`) return { status: 200, data: { ...(answer.data as object), messages: [], hasMore: false } };
      if (path === `/users/${D}/devices`) return { status: 200, data: { devices: [own, { deviceId: bob!.deviceId, certificate: claimed }] } };
    };
    await laptop.engine.dm.open("conv1", D);
    await laptop.engine.dm.syncDevices().catch(() => undefined);
    await expect(laptop.engine.addDevices(real, D)).rejects.toMatchObject({ name: "NotApprovedError" });
    lies = null;
    await alice.engine.channels.receive(S);
    expect(await holds(alice)).toEqual([A, B]);
  });

  it("is not made of one that holds a third person's device as well, though the other person has written in it", async () => {
    for (const who of ["alice", "carol", "dave"] as const) says(who, "GUEST", S2);
    const [alice, carol, dave] = [await person("alice"), await person("carol"), await person("dave")];
    const made = await conversation(dave, A);
    // Dave works with the server, which takes Carol's device into it for him
    const row = rows().conversation.rows.find((c) => c.id === "conv1")!;
    row.userTwoId = C;
    obedient(dave);
    await dave.engine.addDevices(made, C);
    row.userTwoId = A;
    const body = encodeBody({ k: "msg", id: crypto.randomUUID(), ts: Date.now(), text: "only the two of us here" });
    const { signature } = await dave.engine.attest(made, body);
    await dave.engine.send(made, sealEnvelope(D, body, signature));
    expect(await opens(alice, "only the two of us here", made)).toBe(true);
    expect((await alice.engine.dm.open("conv1", D)).joined).toBe(false);
    await expect(alice.engine.addDevices(made, D)).rejects.toMatchObject({ name: "NotApprovedError" });
    await expect(alice.engine.dm.send("conv1", { text: "a secret" })).rejects.toThrow();
    expect(await opens(carol, "a secret", made)).toBe(false);
  });

  it("is not shown by a message the other person wrote in a server's channel", async () => {
    const { bob, laptop, real } = await passedOff("Bob");
    // It is the server's group while he writes, and is called a conversation afterwards
    const bound = rows().e2eeDirect.rows;
    rows().e2eeDirect.rows = [];
    await open(bob!);
    await say(bob!, "in the channel");
    rows().e2eeDirect.rows = bound;
    const last = rows().e2eeMessage.rows.filter((m) => m.groupId === real).at(-1)!.seq;
    // Of what is in the group the laptop is given that message alone, and the group is called the conversation with Bob
    Object.assign(rows().conversation.rows.find((c) => c.id === "conv1")!, { userTwoId: B });
    lies = (_, path, method, answer) => {
      if (method === "GET" && path === `/groups/${real}`) return { status: 200, data: { ...(answer.data as object), serverId: null } };
      if (method !== "GET" || path !== `/groups/${real}/messages`) return;
      const data = answer.data as { messages: { seq: number }[] };
      return { status: 200, data: { ...data, messages: data.messages.filter((m) => m.seq === Number(last)) } };
    };
    await laptop.engine.dm.open("conv1", B);
    expect((await laptop.engine.held(real)).map((m) => str(m.plaintext) ?? "").filter((w) => w.includes("in the channel"))).toHaveLength(1);
    await expect(laptop.engine.addDevices(real, B)).rejects.toMatchObject({ name: "NotApprovedError" });
  });

  it.each(["made", "was let into"])("never becomes a server's by a signed word of the other person, in a group this device %s", async (how) => {
    for (const who of ["alice", "dave"] as const) says(who, "GUEST", S2);
    says("alice", "OWNER");
    const [alice, dave] = [await person("alice"), await person("dave")];
    const made = await (how === "made" ? conversation(alice, D) : conversation(dave, A));
    for (const p of [alice, dave]) await p.engine.dm.open("conv1", p.id === A ? D : A);
    await dave.engine.dm.send("conv1", { text: "hello" });
    await alice.engine.dm.receive("conv1");
    await alice.engine.dm.open("conv1", D);
    // The server calls the group the server's and Dave its owner, and he signs that it is
    lies = (_, path, method, answer) => (method === "GET" && path === `/groups/${made}` ? { status: 200, data: { ...(answer.data as object), serverId: S, admins: [D] } } : undefined);
    const { epoch, mark } = await dave.engine.untold(made);
    const body = encodeBody({ k: "admit", server: S, epoch, mark, people: [{ user: D, key: (await dave.engine.ownIdentity()).key }], ts: Date.now() });
    const { signature } = await dave.engine.attest(made, body);
    await dave.engine.send(made, sealEnvelope(D, body, signature));
    await alice.engine.receive(made);
    expect(await alice.engine.belongsTo(made, S)).toBe(false);
    await expect(alice.engine.voiceKey(made, LOUNGE)).rejects.toThrow(/whole server/);
    lies = null;
    await alice.engine.dm.send("conv1", { text: "still ours" });
    expect(await opens(dave, "still ours", made)).toBe(true);
  });

  it("takes in a further device of the other person once they have written in it, and is written in before that", async () => {
    says("alice", "OWNER");
    says("dave");
    const [alice, dave] = [await person("alice"), await person("dave")];
    const made = await conversation(dave, A);
    expect(await alice.engine.dm.open("conv1", D)).toEqual({ groupId: made, joined: true });
    await alice.engine.dm.send("conv1", { text: "hello" });
    expect(await opens(dave, "hello", made)).toBe(true);
    await dave.engine.dm.send("conv1", { text: "and you" });
    await alice.engine.dm.receive("conv1");
    // He gives his device up for a new one, and it is hers that adds it
    const phone = { ...dave, browser: newBrowser() };
    phone.engine = await tab("dave", phone.browser);
    await phone.engine.open();
    await phone.engine.restoreWithRecoveryKey(dave.recoveryKey!, { revokeOthers: true });
    await alice.engine.dm.open("conv1", D);
    expect(await phone.engine.dm.open("conv1", A)).toEqual({ groupId: made, joined: true });
    await alice.engine.dm.send("conv1", { text: "welcome back" });
    expect(await opens(phone, "welcome back", made)).toBe(true);
  });
});
