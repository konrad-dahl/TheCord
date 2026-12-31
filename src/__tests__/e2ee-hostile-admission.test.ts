// @vitest-environment node
// A server that lies, or has been taken over, tries to get somebody into a server's encrypted group whom nobody let in
// (lib/e2ee/admission.ts, engine.ts). Each test is an attack that once got in: it has the server do all it takes, and holds that nothing
// said on an honest device is read by Mallory. The rules for the honest cases are in e2ee-admission.test.ts. The hostile server is the
// in-memory database with rows of its own making, answers changed on their way (`lies`), and accounts it runs with real devices.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, openTab, provision, str, type Browser } from "./e2ee-browser-fakes";
import { ApiError, E2eeApi, type Fetch } from "@/lib/e2ee/api";
import { fromB64u, putFrames, readFrames, text, toB64u, utf8 } from "@/lib/e2ee/bytes";
import type { E2eeEngine } from "@/lib/e2ee/engine";
import { RefusedChangeError } from "@/lib/e2ee/errors";
import { identityFromSeed, issueCertificate, LOG_KIND, sha256, signLogEntry } from "@/lib/e2ee/identity";
import { Vault } from "@/lib/e2ee/vault";
import { letPersonIn } from "@/lib/let-in";
import { resetLimits } from "@/lib/limits";
import { KeyFollower } from "@/lib/voice/key-follower";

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
/** What the server does before it answers, or answers with instead: a request it holds while others go first, or refuses. */
let gate: ((who: Who, path: string, method: string) => Promise<Response | void>) | null = null;
/** The devices' clock, moved forward by a test. */
let clock = 0;

const rows = () => db.current.tables;
const says = (who: Who, role = "GUEST", serverId = S) => void rows().member.rows.push({ id: `m-${who}-${serverId}`, userId: people[who].id, serverId, role, createdAt: new Date() });
const roleOf = (who: Who, role: string) => void (rows().member.rows.find((m) => m.userId === people[who].id && m.serverId === S)!.role = role);

const tab = (who: Who, browser: Browser, removing?: () => void) => {
  const real = routeFetch(who, (path, method, answer) => lies?.(who, path, method, answer));
  const held: Fetch = async (input, init) => (await gate?.(who, new URL(input, "http://localhost").pathname.replace(/^\/api\/e2ee/, ""), init?.method ?? "GET")) ?? real(input, init);
  return openTab(browser, held, { profile: who, now: () => Date.now() + clock, removing });
};
const refused = () => new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: { "content-type": "application/json" } });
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
  gate = null;
  clock = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// Several real devices, each with a key derivation and a group: seconds on a loaded machine
vi.setConfig({ testTimeout: 60_000 });


/** Mallory is an account of the server's, Dave by name: it makes one more group for the server and puts these people's devices in it. */
async function madeUp(mallory: Person, others: Person[]): Promise<string> {
  if (rows().e2eeGroup.rows.some((g) => g.serverId === S && !g.closedAt)) close();
  roleOf(mallory.who, "OWNER");
  resetLimits();
  const made = await mallory.engine.createGroup(S);
  obedient(mallory);
  for (const p of others) await mallory.engine.addDevices(made.groupId, p.id);
  roleOf(mallory.who, "MODERATOR");
  return made.groupId;
}
async function mallorys(): Promise<Person> {
  says("dave");
  return person("dave");
}
/** A server that owns up to no restart. */
const silent = () => {
  lies = (_, path, method, answer) => (method === "GET" && path === `/servers/${S}/groups` && answer.status === 200 ? { status: 200, data: { ...(answer.data as object), restarted: [] } } : undefined);
};
/** The device says nothing there, says why, and lets nobody else in. */
async function heldBack(p: Person, id: string, stranger = D) {
  await saysNothing(p, id);
  const view = await p.engine.people.inside(S);
  expect(view.held).toBe(true);
  expect(view.people.find((x) => x.userId === stranger)).toMatchObject({ state: "unapproved" });
}
/** Bob, who is new, asks into the server, and his digits are the right ones: he is let into no group that holds a stranger. */
async function bobStaysOut(by: Person, id: string) {
  says("bob");
  const bob = await person("bob");
  const key = (await bob.engine.ownIdentity()).key;
  await by.engine.people.approve(S, B, key).catch(() => undefined);
  await by.engine.people.carryOut(S, B).catch(() => undefined);
  expect((await bob.engine.joinWelcomesNow()).filter((g) => g.groupId === id)).toEqual([]);
  await expect(by.engine.people.approve(S, B, key)).rejects.toMatchObject({ name: "NotApprovedError" });
  expect((await by.engine.people.waiting(S, { requests: [B] })).map((a) => [a.userId, a.kind])).toEqual([[D, "inside"]]);
}

describe("a server that says who was in the group is gone", () => {
  it.each(["alice", "bob", "carol"] as const)("does not have %s forget whom they met, and write in a group of its own", async (whom) => {
    const w = await world();
    const all = [w.alice, w.bob, w.carol];
    for (const p of all) await open(p, [A, B, C]);
    const victim = w[whom];
    const role = { alice: "OWNER", bob: "MODERATOR", carol: "GUEST" }[whom];
    const mallory = await mallorys();
    // No group and no member but this person: their device makes a group of its own. Then the next one is Mallory's
    silent();
    close();
    roleOf(whom, "OWNER");
    await open(victim, [victim.id]);
    roleOf(whom, role);
    const fake = await madeUp(mallory, [victim]);
    await open(victim, [A, B, C, D]);
    await mallory.engine.people.tell(S, fake);
    await victim.engine.channels.receive(S);
    await heldBack(victim, fake);
    expect(await opens(mallory, "a secret", fake)).toBe(false);
  });

  it("is not believed twice either, and a device that is given the real group again goes on in it", async () => {
    const { alice, carol } = await world();
    const real = groupId();
    await open(carol, [A, B, C]);
    const mallory = await mallorys();
    silent();
    for (let i = 0; i < 2; i++) {
      const fake = await madeUp(mallory, [carol]);
      await open(carol, [C, D]);
      await heldBack(carol, fake);
    }
    name(real);
    await open(carol, [A, B, C]);
    expect((await carol.engine.people.inside(S)).held).toBe(false);
    await say(carol, "back again");
    expect(await opens(alice, "back again", real)).toBe(true);
  });

  it("does not have Mallory shown to the owner as somebody from before", async () => {
    const { alice } = await world();
    const real = groupId();
    await open(alice, [A, B, C]);
    const mallory = await mallorys();
    silent();
    close();
    await open(alice, [A]);
    await madeUp(mallory, [alice]);
    await open(alice, [A, D]);
    name(real);
    await open(alice, [A, B, C, D]);
    close();
    await open(alice, [A, B, C, D]);
    const asked = await alice.engine.people.waiting(S, { members: [A, B, C, D] });
    expect(asked.map((a) => [a.userId, !!a.before])).toEqual([[B, true], [C, true], [D, false]]);
  });

  it("does not pass Mallory off as the person themself, by calling them by that name in another tab", async () => {
    const { carol } = await world();
    await open(carol, [A, B, C]);
    const mallory = await mallorys();
    const fake = await madeUp(mallory, [carol]);
    await open(carol, [A, B, C, D]);
    await heldBack(carol, fake);
    lies = (who, path, method, answer) => (who === "carol" && method === "GET" && path === "/devices" ? { status: 200, data: { ...(answer.data as object), userId: D } } : undefined);
    const second = await tab("carol", carol.browser);
    await expect(second.open()).rejects.toMatchObject({ name: "IdentityReplacedError" });
    lies = null;
    await heldBack(carol, fake);
    expect((await second.open()).state).toBe("ready");
  });
});

describe("an owner who is still alone", () => {
  async function aloneIn() {
    says("alice", "OWNER");
    const alice = await person("alice");
    await open(alice, [A]);
    await say(alice, "first note");
    return { alice, real: groupId() };
  }

  it("writes nothing in another group the server names, and lets nobody into it", async () => {
    const { alice, real } = await aloneIn();
    const mallory = await mallorys();
    const fake = await madeUp(mallory, [alice]);
    expect(fake).not.toBe(real);
    await open(alice, [A, D]);
    await mallory.engine.people.tell(S, fake);
    await alice.engine.channels.receive(S);
    await heldBack(alice, fake);
    await bobStaysOut(alice, fake);
    // A further device of her own is not brought into it either
    const laptop = await further(alice);
    await laptop.engine.requestJoin(fake);
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    expect(await opens(mallory, "a secret", fake)).toBe(false);
  });

  it("is not welcomed into a group made up under the id of the real one: nobody can have taken them out of it", async () => {
    const { alice, real } = await aloneIn();
    const dave = await mallorys();
    const Mls = await loadModule();
    const [, state] = readFrames(await new Vault(dave.browser.keys).open("dave", (await dave.browser.store.read("dave"))!));
    const forged = new Mls(state);
    const gid = utf8(real);
    forged.create_group(gid);
    while (Number(forged.epoch(gid)) < 5) {
      forged.commit(gid);
      forged.merge_pending(gid);
    }
    const claimed = await new E2eeApi(routeFetch("dave")).claim(A, [alice.deviceId]);
    const [, welcome] = readFrames(forged.add_members(gid, putFrames([fromB64u(claimed.devices[0].keyPackage)])));
    forged.merge_pending(gid);
    const before = stored(real);
    const kept = { epoch: rows().e2eeGroup.rows.find((g) => g.id === real)!.epoch, members: rows().e2eeGroupMember.rows };
    rows().e2eeGroup.rows.find((g) => g.id === real)!.epoch = BigInt(6);
    rows().e2eeGroupMember.rows = [[dave.deviceId, D], [alice.deviceId, A]].map(([deviceId, userId]) => ({ groupId: real, deviceId, userId, addedEpoch: BigInt(6), cursorSeq: BigInt(0), cursorEpoch: BigInt(0), createdAt: new Date() }));
    rows().e2eeWelcome.rows.push({ id: crypto.randomUUID(), groupId: real, deviceId: alice.deviceId, epoch: BigInt(6), welcome: Buffer.from(welcome), createdAt: new Date() });
    await open(alice, [A, D]).catch(() => undefined);
    await say(alice, "a secret").catch(() => undefined);
    for (const m of rows().e2eeMessage.rows.filter((x) => x.groupId === real).slice(before)) expect(() => forged.process(gid, new Uint8Array(m.ciphertext as Buffer))).toThrow();
    // The device kept the group it made, and goes on in it once the server does
    Object.assign(rows().e2eeGroup.rows.find((g) => g.id === real)!, { epoch: kept.epoch });
    rows().e2eeGroupMember.rows = kept.members;
    rows().e2eeMessage.rows = rows().e2eeMessage.rows.slice(0, before);
    await open(alice, [A]);
    await expect(say(alice, "still mine")).resolves.toMatchObject({ queued: false });
    expect(await holds(alice)).toEqual([A]);
  });

  it("is not taken in at the first look at a server they made in this browser", async () => {
    says("alice", "OWNER");
    const alice = await person("alice");
    const mallory = await mallorys();
    const fake = await madeUp(mallory, [alice]);
    silent();
    await alice.engine.channels.open(S, { members: [A, D], made: true });
    await mallory.engine.people.tell(S, fake);
    await alice.engine.channels.receive(S);
    await heldBack(alice, fake);
    await bobStaysOut(alice, fake);
  });

  it("goes on with a server they made in this browser when it was their phone that made the group and let somebody in", async () => {
    says("alice", "OWNER");
    const alice = await person("alice");
    const phone = await further(alice);
    await open(phone, [A]);
    says("bob");
    const bob = await person("bob");
    await press(phone, B);
    await alice.engine.channels.open(S, { members: [A, B], made: true });
    await phone.engine.channels.admit(S);
    await alice.engine.channels.open(S, { members: [A, B], made: true });
    await alice.engine.channels.receive(S);
    expect((await alice.engine.people.inside(S)).held).toBe(false);
    await say(alice, "from the laptop");
    await open(bob);
    expect(await opens(bob, "from the laptop")).toBe(true);
  });
});

describe("a person's second device", () => {
  it("does not take an identity from the server, which answers in the place of the first device", async () => {
    says("alice", "OWNER");
    const alice = await person("alice");
    await open(alice, [A]);
    // Bob's laptop is honest, and is shown his own log from here on, whatever the server tells everybody else
    const saved: { seq: number; prevHash: string; entry: string; hash: string }[] = [];
    let split = false;
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    const truth = routeFetch("bob");
    const forLaptop: Fetch = async (input, init) => {
      const url = new URL(input, "http://x");
      const path = url.pathname.replace("/api/e2ee", "");
      if (split && path === `/users/${B}/key-log`) return json(200, { entries: saved.filter((e) => e.seq > Number(url.searchParams.get("after"))), hasMore: false });
      if (split && path === "/key-log") {
        const { prevHash, entry } = JSON.parse(init!.body as string);
        const hash = toB64u(await sha256(fromB64u(prevHash), fromB64u(entry)));
        saved.push({ seq: saved.length + 1, prevHash, entry, hash });
        return json(201, { seq: saved.length, hash });
      }
      if (split && path.endsWith("/approve")) return json(200, {});
      return truth(input, init);
    };
    const laptop = await openTab(newBrowser(), forLaptop, { profile: "bob" });
    await provision(laptop);
    saved.push(...(await new E2eeApi(truth).keyLog(B, 0)).entries.map((e, i) => ({ ...e, seq: i + 1 })));
    split = true;
    // The server starts another log for him, with an identity it made
    for (const t of ["e2eeKeyLogEntry", "e2eeDevice", "e2eeKeyPackage", "e2eeWelcome", "e2eeRecovery"] as const) {
      const table = (rows() as unknown as Record<string, { rows: Record<string, unknown>[] }>)[t];
      if (table) table.rows = table.rows.filter((r) => r.userId !== B);
    }
    const evil = await person("bob");
    const phone = await tab("bob", newBrowser());
    const { deviceId } = await phone.open();
    const { code } = await phone.requestEnrolment();
    expect(await laptop.approveEnrolment(code)).toEqual({ deviceId });
    // It has the request and all that is in it. What it has not is the code: that was on the phone's screen and typed on the laptop
    const [seen] = (await evil.engine.waitingEnrolments()) as { code?: string }[];
    expect(seen.code).toBeUndefined();
    const row = rows().e2eeEnrolment.rows[0];
    const { decodeRequest, sealAnswer } = await import("@/lib/e2ee/enrol");
    const { deviceKey } = decodeRequest(row.request as Uint8Array);
    const identity = await identityOf(evil);
    const certificate = await issueCertificate(identity, { userId: B, deviceId, deviceKey, issuedAt: Date.now() });
    const log = (await new E2eeApi(truth).keyLog(B, 0)).entries;
    const [first] = (await new E2eeApi(truth).userDevices(B)).map((d) => readFrames(readFrames(fromB64u(d.certificate))[0])[3]);
    const entry = await signLogEntry(identity, { kind: LOG_KIND.devices, userId: B, version: log.length + 1, at: Date.now(), devices: [{ deviceId: evil.deviceId, deviceKey: first }, { deviceId, deviceKey }] });
    await new E2eeApi(truth).appendKeyLog(log[log.length - 1].hash, toB64u(entry));
    Object.assign(row, { answer: Buffer.from(await sealAnswer(row.request as Uint8Array, "0000-0000-0000-0000", identity.seed, certificate)), approvedAt: new Date() });
    await expect(phone.completeEnrolment()).rejects.toMatchObject({ name: "EnrolmentAnswerError" });
    await expect(phone.ownIdentity()).rejects.toMatchObject({ name: "SetupRequiredError" });
    // The person asks again, and with a server that lets the laptop answer it is done
    expect((await phone.open()).state).toBe("pending");
  });
});

describe("somebody who was removed while a device was adding them", () => {
  /** Dave is let in by Alice, has a laptop that asks in, and everybody has read of him. */
  async function daveWithLaptop() {
    const w = await world();
    says("dave");
    const dave = await person("dave");
    await press(w.alice, D);
    await open(dave);
    for (const p of [dave, w.alice, w.bob, w.carol]) await p.engine.channels.receive(S);
    const laptop = await further(dave);
    return { ...w, dave, laptop, G: groupId() };
  }

  it("is not added at the second try, where the server shows the removal only then", async () => {
    const { alice, bob, laptop, G } = await daveWithLaptop();
    const old = await (await routeFetch("alice")(`/api/e2ee/groups/${G}`)).json();
    await bob.engine.people.putOut(S, D);
    await laptop.engine.requestJoin(G).catch(() => undefined);
    let hidden = true;
    lies = (who, path, method, answer) => {
      if (who !== "alice" || !hidden) return;
      if (method === "GET" && path === `/groups/${G}`) return { status: 200, data: old };
      if (method === "GET" && path === `/groups/${G}/commits`) return { status: 200, data: { ...(answer.data as object), commits: [] } };
      if (method === "GET" && path === `/groups/${G}/messages`) return { status: 200, data: { messages: [], epoch: old.epoch, hasMore: false } };
      if (method === "POST" && path === `/groups/${G}/commits`) hidden = false;
    };
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    expect(hidden).toBe(false);
    lies = null;
    await say(alice, "a secret");
    expect(await opens(laptop, "a secret", G)).toBe(false);
    expect(await holds(alice)).toEqual([A, B, C]);
  });

  it("is not added at the second try, where a moderator removes them in that very moment and the server is honest", async () => {
    const { alice, bob, laptop, G } = await daveWithLaptop();
    await laptop.engine.requestJoin(G);
    const post = E2eeApi.prototype.postCommit;
    let raced = false;
    vi.spyOn(E2eeApi.prototype, "postCommit").mockImplementation(async function (this: E2eeApi, id, body) {
      if (!raced && body.adds.length > 0) {
        raced = true;
        await bob.engine.people.putOut(S, D);
      }
      return post.call(this, id, body);
    });
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    expect(raced).toBe(true);
    await bob.engine.channels.receive(S);
    await say(bob, "a secret");
    expect(await opens(laptop, "a secret", G)).toBe(false);
  });

  it("is not added by a commit that never arrived and is sent again when the approval has lapsed", async () => {
    const { alice } = await world();
    says("dave");
    const dave = await person("dave");
    await alice.engine.people.approve(S, D, (await dave.engine.ownIdentity()).key);
    const lost = vi.spyOn(E2eeApi.prototype, "postCommit").mockRejectedValue(new TypeError("fetch failed"));
    await expect(alice.engine.addDevices(groupId(), D)).rejects.toThrow("fetch failed");
    lost.mockRestore();
    clock = 8 * 86_400_000;
    await alice.engine.channels.receive(S);
    expect(await holds(alice)).toEqual([A, B, C]);
    expect((await dave.engine.joinWelcomesNow()).filter((g) => g.groupId === groupId())).toEqual([]);
  });

  /** Dave signs a list with another person's device on it, and to Alice the server calls that device his. `sees` is somebody who may look it up. */
  async function claims(dave: Person, whose: Person, sees: Person) {
    const G = groupId();
    const keyIn = (certificate: string) => readFrames(readFrames(fromB64u(certificate))[0])[3];
    const theirs = (await new E2eeApi(routeFetch(sees.who)).userDevices(whose.id)).find((d) => d.deviceId === whose.deviceId)!;
    const his = await new E2eeApi(routeFetch("alice")).userDevices(D);
    const daves = await identityOf(dave);
    const log = (await new E2eeApi(routeFetch("dave")).keyLog(D, 0)).entries;
    const devices = [...his, theirs].map((d) => ({ deviceId: d.deviceId, deviceKey: keyIn(d.certificate) }));
    await new E2eeApi(routeFetch("dave")).appendKeyLog(log[log.length - 1].hash, toB64u(await signLogEntry(daves, { kind: LOG_KIND.devices, userId: D, version: log.length + 1, at: Date.now(), devices })));
    const claimed = toB64u(await issueCertificate(daves, { userId: D, deviceId: whose.deviceId, deviceKey: keyIn(theirs.certificate), issuedAt: Date.now() }));
    lies = (who, path, method, answer) => {
      if (who !== "alice" || method !== "GET") return;
      if (path === `/groups/${G}` && answer.status === 200) {
        const data = answer.data as { devices: { deviceId: string; userId: string }[] };
        return { status: 200, data: { ...data, devices: data.devices.map((d) => (d.deviceId === whose.deviceId ? { ...d, userId: D } : d)) } };
      }
      if (path === `/users/${D}/devices`) return { status: 200, data: { devices: [...(answer.data as { devices: unknown[] }).devices, { deviceId: whose.deviceId, certificate: claimed }] } };
    };
  }

  it("does not have the person's own other device passed off as theirs, by a claim on it", async () => {
    const { alice, bob, dave } = await daveWithLaptop();
    const phone = await further(alice);
    // Bob has compared the owner's digits, so his device adds a further one of hers
    await bob.engine.people.approve(S, A, (await alice.engine.ownIdentity()).key);
    await claims(dave, phone, bob);
    await phone.engine.requestJoin(groupId());
    expect((await bob.engine.channels.admit(S)).added).toEqual([phone.deviceId]);
    await alice.engine.channels.receive(S);
    const seen = (await alice.engine.people.inside(S)).people.map((p) => [p.userId, p.devices]);
    expect(seen).toContainEqual([A, 2]);
    expect(seen).toContainEqual([D, 1]);
  });

  it.each(["heard", "kept back"])("does not keep a place by claiming somebody else's device on their own list, with the word on whose it is %s", async (word) => {
    says("alice", "OWNER");
    says("bob", "MODERATOR");
    says("dave");
    const [alice, bob, dave] = [await person("alice"), await person("bob"), await person("dave")];
    await open(alice);
    await press(alice, B);
    await press(alice, D);
    for (const p of [bob, dave]) {
      await open(p);
      await p.engine.channels.receive(S);
    }
    const laptop = await further(dave);
    says("carol");
    const carol = await person("carol");
    const G = groupId();
    await claims(dave, carol, bob);
    const before = rows().e2eeMessage.rows.length;
    await press(bob, C);
    if (word === "kept back") rows().e2eeMessage.rows.splice(before);
    await open(carol);
    await alice.engine.channels.receive(S);
    // Bob removes Dave, and it goes through for everybody
    await bob.engine.people.putOut(S, D);
    await alice.engine.channels.receive(S);
    expect(await holds(bob)).toEqual([A, B, C]);
    // Bob's word has Alice's device give Carol's back to her. Without it Dave seems to be in with it, let in by nobody, and the page says so
    if (word === "heard") expect(await holds(alice)).toEqual([A, B, C]);
    else expect((await alice.engine.people.inside(S)).people.find((p) => p.userId === D)).toMatchObject({ state: "unapproved" });
    await laptop.engine.requestJoin(G).catch(() => undefined);
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    lies = null;
    await say(alice, "a secret");
    expect(await opens(laptop, "a secret", G)).toBe(false);
    expect(await opens(carol, "a secret", G)).toBe(true);
  });
});

describe("the id of an old group", () => {
  /** Alice lets Dave in and removes him; Carol, who works with the server, keeps what Alice's device signed. Alice then has a new browser. */
  async function keptWords() {
    says("alice", "OWNER");
    says("carol");
    const [alice, carol] = [await person("alice"), await person("carol")];
    await open(alice, [A]);
    await press(alice, C);
    await open(carol);
    const G = groupId();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    const kept = (await carol.engine.receive(G)).map((m) => m.plaintext!).filter((p) => str(p)?.includes('"k":"admit"') && str(p)?.includes(D));
    expect(kept.length).toBeGreaterThan(0);
    await alice.engine.people.putOut(S, D);
    close();
    const fresh = { ...alice, browser: newBrowser() };
    fresh.engine = await tab("alice", fresh.browser);
    fresh.deviceId = (await fresh.engine.open()).deviceId;
    await fresh.engine.restoreWithRecoveryKey(alice.recoveryKey!, { revokeOthers: true });
    return { alice: fresh, carol, dave, G, kept };
  }
  /** The server lets go of the old group, so that its id is free. */
  const forgets = (G: string) => {
    for (const t of ["e2eeGroupMember", "e2eeCommit", "e2eeWelcome", "e2eeMessage", "e2eePendingJoin"] as const) rows()[t].rows = rows()[t].rows.filter((r) => r.groupId !== G);
    rows().e2eeGroup.rows = rows().e2eeGroup.rows.filter((g) => g.id !== G);
  };

  it("is not taken for a group a device makes now", async () => {
    const { alice, G } = await keptWords();
    lies = (who, path, method, answer) => {
      if (who !== "alice" || method !== "POST" || path !== "/groups" || answer.status !== 201) return;
      const id = (answer.data as { groupId: string }).groupId;
      forgets(G);
      rows().e2eeGroup.rows.find((g) => g.id === id)!.id = G;
      for (const r of rows().e2eeGroupMember.rows) if (r.groupId === id) r.groupId = G;
      return { status: 201, data: { ...(answer.data as object), groupId: G } };
    };
    await expect(open(alice, [A, C, D])).rejects.toThrow("another group's id");
    expect(await alice.engine.groups()).toEqual([]);
  });

  it("does not have what was signed in the old one count in a group made up under it", async () => {
    const { alice, dave, G, kept } = await keptWords();
    const laptop = await further(dave);
    forgets(G);
    (people as Record<string, unknown>).eve = { id: "u-eve", name: "Eve", email: "eve@example.test" };
    says("eve" as Who, "OWNER");
    const eve = await person("eve" as Who);
    await meta(eve, (m) => void (m.creating = { [`${S}/`]: G }));
    expect((await eve.engine.createGroup(S)).groupId).toBe(G);
    obedient(eve);
    await eve.engine.addDevices(G, A);
    resetLimits();
    for (const words of kept) await eve.engine.send(G, words);
    await open(alice, [A, C, D]);
    await alice.engine.channels.receive(S);
    // Not even whose group it is: Alice's own signature was for the one before
    expect(await alice.engine.boundTo(G)).toBe(false);
    await laptop.engine.requestJoin(G).catch(() => undefined);
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    expect((await alice.engine.applicant(G, D))?.may ?? false).toBe(false);
  });
});

describe("a stolen device its person removed, where the server does not take the commit", () => {
  const refused = () => vi.spyOn(E2eeApi.prototype, "postCommit").mockImplementation(async () => {
    throw new ApiError(403, { error: "no" }, "POST");
  });

  it("gets nothing more of what the person writes or says, in a server or a conversation, until it is out", async () => {
    const { alice, bob, carol } = await world();
    const laptop = await further(alice);
    await open(laptop);
    await open(alice, [A, B, C]);
    await open(laptop);
    const conv = await conversation(alice, B);
    await alice.engine.dm.open("conv1", B);
    for (const p of [laptop, bob]) await p.engine.joinWelcomesNow();
    await alice.engine.dm.send("conv1", { text: "before" });
    expect(await opens(laptop, "before", conv)).toBe(true);

    const stop = refused();
    expect((await alice.engine.revokeDevice(laptop.deviceId)).pending).toBeGreaterThan(0);
    // The server goes on serving it
    const row = rows().e2eeDevice.rows.find((d) => d.id === laptop.deviceId)!;
    const revokedAt = row.revokedAt;
    row.revokedAt = null;
    await expect(alice.engine.dm.send("conv1", { text: "a secret" })).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
    await expect(say(alice, "a secret")).resolves.toMatchObject({ queued: true });
    expect(await opens(laptop, "a secret", conv)).toBe(false);
    expect(await opens(laptop, "a secret")).toBe(false);
    expect(await alice.engine.voiceKey(groupId(), LOUNGE, S)).toMatchObject({ blocked: "owed_removal" });
    expect(await alice.engine.people.inside(S)).toMatchObject({ dropping: true, removing: 0 });

    // It goes through: what waited goes out, to everybody but the laptop
    stop.mockRestore();
    row.revokedAt = revokedAt;
    await alice.engine.channels.receive(S);
    expect(await alice.engine.people.inside(S)).toMatchObject({ dropping: false });
    await alice.engine.dm.send("conv1", { text: "afterwards" });
    expect(await opens(carol, "a secret")).toBe(true);
    expect(await opens(bob, "afterwards", conv)).toBe(true);
    row.revokedAt = null;
    expect(await opens(laptop, "a secret")).toBe(false);
    expect(await opens(laptop, "afterwards", conv)).toBe(false);
    expect(await alice.engine.voiceKey(groupId(), LOUNGE, S)).not.toHaveProperty("blocked");
  });

  it("holds nobody up who is a guest, whose device cannot make that commit: the page is told that it is still in", async () => {
    const { carol } = await world();
    const laptop = await further(carol);
    await open(laptop);
    expect(await carol.engine.revokeDevice(laptop.deviceId)).toMatchObject({ pending: expect.any(Number) });
    await expect(say(carol, "and on")).resolves.toMatchObject({ queued: false });
  });
});

/** The server starts a person's key log over (a reset) with an identity it holds, on a device it runs in their name. */
async function takeOver(who: Who): Promise<Person> {
  const browser = newBrowser();
  const engine = await tab(who, browser);
  expect((await engine.open()).state).toBe("enrol");
  await engine.beginSetup();
  const { deviceId } = await engine.completeSetup({ acknowledged: true });
  return { who, id: people[who].id, browser, engine, deviceId, recoveryKey: null };
}

describe("a press for what was on the screen", () => {
  it("is not led to other digits while the person compares: they are shown as changed, after a reload too", async () => {
    says("alice", "OWNER");
    const alice = await person("alice");
    await open(alice, [A]);
    const bob = await person("bob");
    says("bob");
    const look = async (engine = alice.engine) => (await engine.people.waiting(S, { requests: [B] }))[0];
    const first = await look();
    expect(first).toMatchObject({ short: await bob.engine.people.mine(), changed: false });
    expect(await look()).toMatchObject({ changed: false });
    const evil = await takeOver("bob");
    const second = await look();
    expect(second.short).not.toBe(first.short);
    expect(second.changed).toBe(true);
    // The warning is not gone at the next look, in this tab or another
    expect(await look()).toMatchObject({ changed: true });
    expect(await look(await tab("alice", alice.browser))).toMatchObject({ changed: true });
    // What was compared lets nobody in any more
    await expect(alice.engine.people.approve(S, B, first.key!)).rejects.toMatchObject({ name: "KeyChangedError" });
    // Not even where something else on the page has taken the new identity for good in between
    await alice.engine.contact(B);
    expect(await look()).toMatchObject({ changed: true });
    await say(alice, "a secret");
    expect(await opens(evil, "a secret")).toBe(false);
    // Bob did start over himself, and says so: the press for the digits he reads out now is one like any other
    expect(await press(alice, B)).toEqual({ inside: true });
    expect(await opens(evil, "a secret")).toBe(false);
    expect((await alice.engine.people.waiting(S, { requests: [B] })).map((a) => a.changed)).toEqual([false]);
  });

  it("accepts no other key for a contact than the one whose number was compared", async () => {
    says("alice", "OWNER");
    says("bob");
    const alice = await person("alice");
    await person("bob");
    const conv = await conversation(alice, B);
    await takeOver("bob");
    const shown = await alice.engine.contact(B);
    expect(shown.status).toBe("changed");
    const evil = await takeOver("bob");
    await expect(alice.engine.acceptKeyChange(B, shown.identityKey)).rejects.toMatchObject({ name: "KeyChangedError" });
    await expect(alice.engine.markVerified(B, shown.identityKey)).rejects.toMatchObject({ name: "KeyChangedError" });
    const after = await alice.engine.contact(B);
    expect(after).toMatchObject({ status: "changed", verified: false });
    expect(after.safetyNumber).not.toBe(shown.safetyNumber);
    await expect(alice.engine.dm.send("conv1", { text: "a secret" })).rejects.toMatchObject({ name: "KeyChangedError" });
    expect(await opens(evil, "a secret", conv)).toBe(false);
  });
});

describe("somebody who was let in on a press and removed", () => {
  it("is not brought back by it on a device that never learnt whose device came and went", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    const G = groupId();
    // Bob presses, and the server gives his device none of Dave's
    lies = (who, path, method) => (who === "bob" && method === "GET" && path === `/users/${D}/devices` ? { status: 200, data: { devices: [] } } : undefined);
    expect((await press(bob, D)).inside).toBe(false);
    expect((await meta(bob)).groups[G].people[D]).toMatchObject({ how: "approved" });
    lies = null;
    await open(alice, [A, B, C, D]);
    expect(await holds(alice)).toContain(D);
    await open(dave);
    await alice.engine.people.putOut(S, D);
    rows().member.rows = rows().member.rows.filter((m) => m.userId !== D);
    await open(bob, [A, B, C]);
    await bob.engine.channels.receive(S);
    expect((await meta(bob)).groups[G].people[D]).toBeUndefined();
    says("dave");
    await dave.engine.receive(G).catch(() => undefined);
    await dave.engine.requestJoin(G);
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
    await say(bob, "a secret");
    expect(await opens(dave, "a secret")).toBe(false);
    // A new press is all it takes
    expect((await press(bob, D)).inside).toBe(true);
  });
});

describe("an id that every object has something under", () => {
  it.each(["__proto__", "constructor"])("%s for a server makes nobody known in any other, and changes nothing on the page", async (id) => {
    const T = "7e57ed00-0000-4000-8000-000000000001";
    const clean = Object.getOwnPropertyNames(Object.prototype).sort();
    const cleanObject = Object.getOwnPropertyNames(Object).sort();
    try {
      const mallory = await mallorys();
      says("alice", "OWNER");
      const alice = await person("alice");
      says("dave", "OWNER", T);
      says("alice", "GUEST", T);
      const bait = (await mallory.engine.createGroup(T)).groupId;
      obedient(mallory);
      await mallory.engine.addDevices(bait, A);
      lies = (who, path, method, answer) => (who === "alice" && method === "GET" && path === `/groups/${bait}` ? { status: 200, data: { ...(answer.data as object), serverId: id } } : undefined);
      await alice.engine.open();
      await alice.engine.inside(bait);
      expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(clean);
      expect(Object.getOwnPropertyNames(Object).sort()).toEqual(cleanObject);
      await open(alice, [A]);
      await say(alice, "first note");
      const fake = await madeUp(mallory, [alice]);
      await open(alice, [A, D]);
      await mallory.engine.people.tell(S, fake);
      await alice.engine.channels.receive(S);
      await heldBack(alice, fake);
      expect(await opens(mallory, "a secret", fake)).toBe(false);
    } finally {
      for (const user of [A, B, C, D]) {
        delete (Object.prototype as Record<string, unknown>)[user];
        delete (Object as unknown as Record<string, unknown>)[user];
      }
    }
  });
});

/** Dave holds a decision of Bob's that nobody has carried out: the server kept his devices from Bob when he pressed. */
async function approvedByBob() {
  const w = await world();
  says("dave");
  const dave = await person("dave");
  lies = (who, path, method) => (who === "bob" && method === "GET" && path === `/users/${D}/devices` ? { status: 200, data: { devices: [] } } : undefined);
  expect((await press(w.bob, D)).inside).toBe(false);
  lies = null;
  await w.alice.engine.channels.receive(S);
  expect(await holds(w.alice)).toEqual([A, B, C]);
  return { ...w, dave };
}
/** The server takes no commit of Alice's. */
const refusesAlice = async (who: Who, path: string, method: string) => (who === "alice" && method === "POST" && path.endsWith("/commits") ? refused() : undefined);

describe("a group that moves on under a message", () => {
  it("does not have it sealed again for an epoch that brought in somebody the owner has removed: it waits", async () => {
    const { alice, bob, dave } = await approvedByBob();
    const G = groupId();
    // The owner removes him. The server refuses her commit and tells nobody
    gate = refusesAlice;
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    expect((await meta(alice)).groups[G].removing).toEqual([D]);
    await dave.engine.requestJoin(G);
    let raced = 0;
    gate = async (who, path, method) => {
      if (who === "alice" && method === "POST" && path === `/groups/${G}/messages` && !raced++) {
        // Her message waits at the server while Bob's honest device carries out what Bob had decided
        resetLimits();
        expect((await bob.engine.channels.admit(S)).added).toEqual([dave.deviceId]);
      }
      return refusesAlice(who, path, method);
    };
    const sent = await say(alice, "a secret");
    expect(raced).toBeGreaterThan(0);
    expect(sent.queued).toBe(true);
    expect(await opens(dave, "a secret")).toBe(false);
    expect((await say(alice, "another")).queued).toBe(true);
    expect(await opens(dave, "another")).toBe(false);
    // The removal goes through, and both go out to those who are left
    gate = null;
    await alice.engine.channels.receive(S);
    expect(await opens(bob, "a secret")).toBe(true);
    expect(await opens(bob, "another")).toBe(true);
    expect(await opens(dave, "a secret")).toBe(false);
  });

  it("nor for an epoch that brought back a device of the owner's own that she revoked (a stolen laptop)", async () => {
    const { alice, bob } = await world();
    const G = groupId();
    const laptop = await further(alice);
    resetLimits();
    await alice.engine.addDevices(G, A);
    await laptop.engine.joinWelcomesNow();
    await alice.engine.people.tell(S, G);
    await bob.engine.channels.receive(S);
    // Bob confirms the owner, as the page asks him to
    await bob.engine.people.approve(S, A, (await alice.engine.ownIdentity()).key);
    const seen = (await meta(bob)).logs[A].seq as number;
    // The server throws nothing of the device's away
    const kept = rows().e2eeKeyPackage.rows.filter((k) => k.deviceId === laptop.deviceId).map((k) => ({ ...k }));
    await alice.engine.revokeDevice(laptop.deviceId);
    rows().e2eeKeyPackage.rows.push(...kept);
    expect((await alice.engine.groups()).find((g) => g.groupId === G)!.devices).not.toContain(laptop.deviceId);
    await laptop.engine.receive(G).catch(() => undefined);
    // The server keeps the newest entry of her log from Bob, and goes on calling the device live
    for (const d of rows().e2eeDevice.rows) if (Object.values(d).includes(laptop.deviceId)) d.revokedAt = null;
    lies = (who, path, method, answer) => {
      if (who !== "bob" || method !== "GET" || path !== `/users/${A}/key-log`) return;
      const data = answer.data as { entries: { seq: number }[] };
      return { status: 200, data: { ...data, entries: data.entries.filter((e) => e.seq <= seen), hasMore: false } };
    };
    let raced = 0;
    gate = async (who, path, method) => {
      if (who !== "alice" || method !== "POST" || path !== `/groups/${G}/messages` || raced++) return;
      resetLimits();
      await laptop.engine.requestJoin(G);
      expect((await bob.engine.channels.admit(S)).added).toEqual([laptop.deviceId]);
    };
    await say(alice, "a secret").catch(() => undefined);
    expect(raced).toBeGreaterThan(0);
    expect(await opens(laptop, "a secret")).toBe(false);
  });

  it("does not give a call's key as good where the group brought in the removed person meanwhile", async () => {
    const { alice, bob, dave } = await approvedByBob();
    const G = groupId();
    gate = refusesAlice;
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    await dave.engine.requestJoin(G);
    let raced = 0;
    gate = async (who, path, method) => {
      if (who !== "alice" || method !== "POST" || !path.endsWith("/commits")) return;
      if (raced++) return refused();
      resetLimits();
      expect((await bob.engine.channels.admit(S)).added).toEqual([dave.deviceId]);
    };
    const key = await alice.engine.voiceKey(G, LOUNGE, S);
    expect(raced).toBeGreaterThan(0);
    expect(key.blocked).toBe("owed_removal");
    expect(key.devices).not.toContainEqual({ userId: D, deviceId: dave.deviceId });
  });
});

describe("a commit of the owner's that is overtaken", () => {
  it("has no message sealed for the epoch the removed person has just come into", async () => {
    const { alice, bob, dave } = await approvedByBob();
    const G = groupId();
    gate = refusesAlice;
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    await dave.engine.requestJoin(G);
    let raced = 0;
    gate = async (who, path, method) => {
      if (who !== "alice" || method !== "POST" || !path.endsWith("/commits")) return;
      if (raced++) return refused();
      resetLimits();
      expect((await bob.engine.channels.admit(S)).added).toEqual([dave.deviceId]);
    };
    expect((await say(alice, "a secret")).queued).toBe(true);
    expect(await opens(dave, "a secret")).toBe(false);
  });
});

describe("a decision that outlives what ended it", () => {
  it("does not wake when a moderator confirms the owner who made it, and has removed the person since", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    const G = groupId();
    lies = (who, path, method) => (who === "alice" && method === "GET" && path === `/users/${D}/devices` ? { status: 200, data: { devices: [] } } : undefined);
    expect((await press(alice, D)).inside).toBe(false);
    lies = null;
    await bob.engine.channels.receive(S);
    expect((await meta(bob)).groups[G].people[D]).toMatchObject({ how: "told", said: { [A]: {} } });
    // Bob is away. Dave comes in, and the owner removes him: her commit is stored and nothing is kept back
    await open(alice, [A, B, C, D]);
    expect(await holds(alice)).toContain(D);
    await open(dave);
    await alice.engine.people.putOut(S, D);
    rows().member.rows = rows().member.rows.filter((m) => m.userId !== D);
    expect(await holds(alice)).toEqual([A, B, C]);
    // Bob is back, reads all of it, and does what the page asks: he compares the owner's digits and confirms them
    await open(bob, [A, B, C]);
    await bob.engine.channels.receive(S);
    expect(await holds(bob)).toEqual([A, B, C]);
    const [owner] = await bob.engine.people.waiting(S, { members: [A, B, C], owner: A });
    expect(owner).toMatchObject({ userId: A, kind: "owner", short: await alice.engine.people.mine() });
    await bob.engine.people.approve(S, A, owner.key!);
    expect((await meta(bob)).groups[G].people[D]).toBeUndefined();
    // The server calls Dave a member again
    says("dave");
    await dave.engine.receive(G).catch(() => undefined);
    await dave.engine.requestJoin(G);
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
    await say(bob, "a secret");
    expect(await opens(dave, "a secret")).toBe(false);
  });

  it("does not outlive a refusal after a press that the server failed", async () => {
    says("alice", "OWNER");
    const alice = await person("alice");
    await open(alice, [A]);
    const dave = await person("dave");
    // He asks to join: the server gives her his key log for that
    says("dave");
    const [applicant] = await alice.engine.people.waiting(S, { requests: [D] });
    const accept = async () => new Response("{}", { status: 500 });
    await expect(letPersonIn({ people: alice.engine.people, serverId: S, applicant, accept })).rejects.toThrow();
    const G = groupId();
    expect((await meta(alice)).groups[G].people[D]).toMatchObject({ how: "approved" });
    // The next open tells the group, and she refuses him after that
    await open(alice, [A]);
    expect((await meta(alice)).groups[G].untold).toBeUndefined();
    await alice.engine.people.refuse(S, D);
    expect((await meta(alice)).groups[G].people[D]).toBeUndefined();
    // The server calls him a member
    await open(alice, [A, D]);
    expect(await holds(alice)).toEqual([A]);
    await dave.engine.joinWelcomesNow();
    await say(alice, "a secret");
    expect(await opens(dave, "a secret")).toBe(false);
  });

  it("is taken back on the other devices too when the group had been told of it", async () => {
    const { alice, bob } = await world();
    await bob.engine.people.approve(S, A, (await alice.engine.ownIdentity()).key);
    const dave = await person("dave");
    says("dave");
    const [applicant] = await alice.engine.people.waiting(S, { requests: [D] });
    const accept = async () => new Response("{}", { status: 500 });
    await expect(letPersonIn({ people: alice.engine.people, serverId: S, applicant, accept })).rejects.toThrow();
    await alice.engine.people.tell(S, groupId());
    await bob.engine.channels.receive(S);
    expect((await meta(bob)).groups[groupId()].people[D]).toMatchObject({ how: "approved", by: A });
    await alice.engine.people.refuse(S, D);
    await bob.engine.channels.receive(S);
    expect((await meta(bob)).groups[groupId()].people[D]).toBeUndefined();
    await dave.engine.requestJoin(groupId());
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
    // Refusing somebody of whom nothing was decided makes no commit
    const epoch = rows().e2eeCommit.rows.length;
    await alice.engine.people.refuse(S, D);
    expect(rows().e2eeCommit.rows).toHaveLength(epoch);
  });
});

describe("a removal that does not follow the person", () => {
  it("goes with them into the group the server starts in the place of the old one", async () => {
    const { alice, bob, carol } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    await dave.engine.joinWelcomesNow();
    await bob.engine.channels.receive(S);
    const old = groupId();
    gate = refusesAlice;
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    expect((await say(alice, "a secret")).queued).toBe(true);
    // The server starts the group over. Bob, a moderator who has heard of no removal, lets in who was there, each by their digits
    gate = null;
    close();
    resetLimits();
    await open(bob, [A, B, C, D]);
    expect(groupId()).not.toBe(old);
    for (const id of [A, C, D]) await press(bob, id);
    await open(alice, [A, B, C, D]);
    await alice.engine.channels.receive(S);
    const view = await alice.engine.people.inside(S);
    expect(view.people.find((x) => x.userId === D)?.state).not.toBe("known");
    await open(alice, [A, B, C, D]);
    expect(await opens(dave, "a secret")).toBe(false);
    // Her device has taken him out there as well, and what waited has gone to the others
    expect(await holds(alice)).toEqual([A, B, C]);
    expect(await opens(carol, "a secret")).toBe(true);
    // A new press of hers ends it: he is not taken out again
    expect(await press(alice, D)).toEqual({ inside: true });
    await alice.engine.channels.receive(S);
    expect(await holds(alice)).toEqual([A, B, C, D]);
  });

  it("holds a call back while a device they had put in the group and revoked is in it", async () => {
    const { alice } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    const G = groupId();
    await dave.engine.joinWelcomesNow();
    await alice.engine.channels.receive(S);
    const ghost = await further(dave);
    type Inner = {
      txn<T>(mode: string, fn: (s: { mls: Record<string, (...a: unknown[]) => Uint8Array>; meta: Record<string, never> }) => Promise<T>): Promise<T>;
      pull(s: unknown, g: string): Promise<void>;
      commitLoop(s: unknown, g: string, build: () => Promise<unknown>): Promise<number>;
    };
    const inner = (p: Person) => p.engine as unknown as Inner;
    const kp = await inner(ghost).txn("exclusive", async (s) => readFrames(s.mls.key_packages(1, false))[1]);
    resetLimits();
    await dave.engine.revokeDevice(ghost.deviceId);
    // Dave works with the server: a commit of his own puts the revoked device in, and the server says nothing of it
    roleOf("dave", "MODERATOR");
    let welcome!: Uint8Array;
    await inner(dave).txn("exclusive", async (s) => {
      await inner(dave).pull(s, G);
      await inner(dave).commitLoop(s, G, async () => {
        const [commit, w] = readFrames(s.mls.add_members(utf8(G), putFrames([kp])));
        welcome = w;
        return { commit, adds: [], removes: [] };
      });
    });
    roleOf("dave", "GUEST");
    await inner(ghost).txn("exclusive", async (s) => void s.mls.join(welcome));
    // Of the owner's commits the server takes the one that removes him, and none that would take the other device out
    gate = refusesAlice;
    await alice.engine.channels.receive(S);
    expect((await alice.engine.groups()).find((g) => g.groupId === G)!.devices).toContain(ghost.deviceId);
    let taken = 0;
    gate = async (who, path, method) => (who === "alice" && method === "POST" && path.endsWith("/commits") && taken++ > 0 ? refused() : undefined);
    await alice.engine.people.putOut(S, D);
    expect((await meta(alice)).groups[G].removing).toEqual([]);
    const tree = (await alice.engine.groups()).find((g) => g.groupId === G)!.devices;
    expect(tree).not.toContain(dave.deviceId);
    expect(tree).toContain(ghost.deviceId);
    // The chat waits, and so does the microphone
    expect((await say(alice, "a secret")).queued).toBe(true);
    const key = await alice.engine.voiceKey(G, LOUNGE, S);
    expect(key.blocked).toBe("uncertified_device");
  });
});

describe("a call in one tab while something is removed in another", () => {
  // The call has a key and asks again when it is told to (lib/voice/key-follower.ts, lib/removal-word.ts)
  it.each(["a device of one's own", "a member"])("is told as soon as the removal is kept, and finds its key blocked: %s", async (what) => {
    const { alice } = await world();
    const G = groupId();
    const laptop = what === "a member" ? null : await further(alice);
    if (laptop) {
      await open(laptop);
      await open(alice, [A, B, C]);
      await open(laptop);
      expect((await alice.engine.groups()).find((g) => g.groupId === G)!.devices).toContain(laptop.deviceId);
    }
    let told = 0;
    let answered = false;
    let first: boolean | null = null;
    const other = await tab("alice", alice.browser, () => {
      told += 1;
      first ??= answered;
    });
    await other.open();
    expect((await alice.engine.voiceKey(G, LOUNGE, S)).blocked).toBeUndefined();
    // The server refuses every commit of hers, and says nothing to anybody
    gate = async (who, path, method) => {
      if (who !== "alice" || method !== "POST" || !path.endsWith("/commits")) return;
      answered = true;
      return refused();
    };
    if (laptop) await other.revokeDevice(laptop.deviceId);
    else await other.people.putOut(S, C).catch(() => undefined);
    expect(first).toBe(false);
    expect(told).toBeGreaterThan(1);
    expect((await alice.engine.voiceKey(G, LOUNGE, S)).blocked).toBe("owed_removal");
  });
});

describe("a press in one place that counts in another", () => {
  it("does not make a changed identity, accepted for a conversation and not compared, somebody known in a server's group", async () => {
    const { alice } = await world();
    const evil = await takeOver("bob");
    expect((await alice.engine.contact(B)).status).toBe("changed");
    // The server makes up a group for the server and puts her device in it. She has decided nothing yet: her device holds back
    close();
    resetLimits();
    const fake = (await evil.engine.createGroup(S)).groupId;
    obedient(evil);
    await evil.engine.addDevices(fake, A);
    await open(alice);
    await evil.engine.people.tell(S, fake);
    await saysNothing(alice, fake, "uncertified_device");
    // In their conversation she goes on writing to him under the new identity ("accept", with no numbers compared)
    await alice.engine.acceptKeyChange(B, (await alice.engine.contact(B)).identityKey);
    expect((await alice.engine.contact(B)).verified).toBe(false);
    await alice.engine.channels.receive(S);
    expect((await alice.engine.people.inside(S)).held).toBe(true);
    await expect(say(alice, "a secret")).rejects.toMatchObject({ name: "UnverifiedDeviceError" });
    expect(await opens(evil, "a secret", fake)).toBe(false);
  });
});

const fail500 = () => new Response("{}", { status: 500, headers: { "content-type": "application/json" } });
const pressFails = async (alice: Person) => {
  const [applicant] = await alice.engine.people.waiting(S, { requests: [D] });
  await expect(letPersonIn({ people: alice.engine.people, serverId: S, applicant, accept: async () => fail500() })).rejects.toThrow();
};

/** Bob, a moderator, has let the owner in, and her press for Dave failed: the decision is on her device only. */
async function failedPress() {
  const w = await world();
  await w.bob.engine.people.approve(S, A, (await w.alice.engine.ownIdentity()).key);
  const dave = await person("dave");
  says("dave");
  await pressFails(w.alice);
  resetLimits();
  return { ...w, dave, G: groupId() };
}
/** Bob's device, which would carry out a decision of the owner's, does not add Dave, and he reads nothing she writes. */
async function daveIsOut({ alice, bob, dave, G }: { alice: Person; bob: Person; dave: Person; G: string }) {
  await alice.engine.channels.receive(S);
  await bob.engine.channels.receive(S);
  await dave.engine.requestJoin(G);
  resetLimits();
  expect((await bob.engine.channels.admit(S)).added).toEqual([]);
  await say(alice, "a secret");
  expect(await opens(bob, "a secret")).toBe(true);
  expect(await opens(dave, "a secret")).toBe(false);
}
/** The owner removed Dave and the server refused her commit, and then started the group over. */
async function refusedRemoval() {
  const { alice, bob } = await world();
  says("dave");
  const dave = await person("dave");
  await press(alice, D);
  await dave.engine.joinWelcomesNow();
  await bob.engine.channels.receive(S);
  const old = groupId();
  gate = refusesAlice;
  await alice.engine.people.putOut(S, D).catch(() => undefined);
  gate = null;
  return { alice, bob, dave, old };
}
/**
 * The server fails to give the owner's device a group whenever it reads it for a removal (`finishRemovals`). It gives it otherwise: a page
 * that cannot read what a replaced group still holds does not open at all.
 */
function failsForRemovals(engine: E2eeEngine, group: string): { count: number } {
  const seen = { count: 0 };
  const inner = engine as unknown as { finishRemovals(s: unknown, except?: string): Promise<void> };
  const real = inner.finishRemovals.bind(engine);
  let reading = false;
  vi.spyOn(inner, "finishRemovals").mockImplementation(async (s, except) => {
    reading = true;
    await real(s, except).finally(() => (reading = false));
  });
  gate = async (who, path, method) => (reading && who === "alice" && method === "GET" && path.startsWith(`/groups/${group}`) ? (seen.count++, fail500()) : undefined);
  return seen;
}

describe("a removal or a refusal, by the roads beside the first ones", () => {
  it("takes back the word of a decision that still lies in the outbox when the person is refused", async () => {
    const w = await failedPress();
    // The next open tells the group; the server answers 500 to that message
    gate = async (who, path, method) => (who === "alice" && method === "POST" && path === `/groups/${w.G}/messages` ? fail500() : undefined);
    await w.alice.engine.people.tell(S, w.G);
    gate = null;
    await w.alice.engine.people.refuse(S, D);
    expect((await meta(w.alice)).groups[w.G].people[D]).toBeUndefined();
    await daveIsOut(w);
  });

  it("takes a decision for told when the page closed after the server had stored the word of it", async () => {
    const w = await failedPress();
    vi.spyOn(w.alice.engine, "told").mockImplementation(() => new Promise(() => {}));
    const before = stored(w.G);
    void w.alice.engine.people.tell(S, w.G);
    await vi.waitFor(async () => {
      expect(stored(w.G)).toBe(before + 1);
      expect((await meta(w.alice)).outbox).toEqual([]);
    });
    const again = await tab("alice", w.alice.browser);
    await again.open();
    await again.people.refuse(S, D);
    await again.people.refused(S, D);
    await daveIsOut({ ...w, alice: { ...w.alice, engine: again } });
  });

  it("takes back what an earlier press had told the others when the server refuses a second one", async () => {
    const w = await failedPress();
    await w.alice.engine.people.tell(S, w.G);
    await w.bob.engine.channels.receive(S);
    expect((await meta(w.bob)).groups[w.G].people[D]).toMatchObject({ how: "approved" });
    resetLimits();
    const [applicant] = await w.alice.engine.people.waiting(S, { requests: [D] });
    await expect(letPersonIn({ people: w.alice.engine.people, serverId: S, applicant, accept: async () => refused() })).rejects.toThrow();
    await daveIsOut(w);
  });

  it("holds a second removal, made while the old group is not given, when that group then shows the first one done", async () => {
    const { alice, bob, dave, old } = await refusedRemoval();
    await bob.engine.removeDevices(old, [dave.deviceId]);
    const over = async () => {
      close();
      resetLimits();
      await open(bob, [A, B, C, D]);
      for (const id of [A, C, D]) await press(bob, id);
    };
    await over();
    failsForRemovals(alice.engine, old);
    const fails = gate!;
    // Every other read of the old group leaves out the commits it has, so that nothing shows what became of the first removal
    const hides: typeof fails = async (who, path, method) =>
      (await fails(who, path, method)) ??
      (who === "alice" && method === "GET" && path === `/groups/${old}/commits` ? new Response(JSON.stringify({ epoch: 0, commits: [], hasMore: false }), { status: 200, headers: { "content-type": "application/json" } }) : undefined);
    gate = hides;
    await open(alice, [A, B, C, D]);
    await alice.engine.channels.receive(S);
    expect(await holds(alice)).toContain(D);
    gate = async (...a) => (await refusesAlice(...a)) ?? hides(...a);
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    await over();
    await open(alice, [A, B, C, D]);
    await alice.engine.channels.receive(S);
    gate = null;
    await say(alice, "a secret").catch(() => undefined);
    await alice.engine.channels.receive(S);
    expect(await opens(bob, "a secret")).toBe(true);
    expect(await opens(dave, "a secret")).toBe(false);
  });

  it("does not end with a press on a device of the same person's that they removed, while that one is in the group", async () => {
    const { alice, bob, dave } = await refusedRemoval();
    const laptop = await further(alice);
    close();
    resetLimits();
    await open(bob, [A, B, C, D]);
    for (const id of [A, C]) await press(bob, id);
    const G = groupId();
    await open(alice, [A, B, C]);
    await alice.engine.channels.receive(S);
    await open(laptop, [A, B, C]);
    await laptop.engine.channels.receive(S);
    // The laptop is stolen. It made its word before she removed it, and the server gives it out only afterwards
    const [applicant] = await laptop.engine.people.waiting(S, { requests: [D] });
    const before = stored(G);
    await laptop.engine.people.approve(S, D, applicant.key!);
    await laptop.engine.people.tell(S, G);
    expect(stored(G)).toBe(before + 1);
    gate = refusesAlice;
    expect((await alice.engine.revokeDevice(laptop.deviceId)).pending).toBeGreaterThan(0);
    await alice.engine.channels.receive(S);
    expect((await meta(alice)).groups[G].removing).toEqual([D]);
    expect((await meta(alice)).groups[G].people[D]).toBeUndefined();
    gate = null;
    resetLimits();
    await dave.engine.requestJoin(G);
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    await say(alice, "a secret");
    expect(await opens(bob, "a secret")).toBe(true);
    expect(await opens(dave, "a secret")).toBe(false);
  });

  it("does not remove somebody let in again since, when the server fails once to give the old group", async () => {
    const { alice, bob, dave, old } = await refusedRemoval();
    // Bob's device took Dave out in the old group, and Bob lets everybody into the new one
    await bob.engine.removeDevices(old, [dave.deviceId]);
    close();
    resetLimits();
    await open(bob, [A, B, C, D]);
    for (const id of [A, C, D]) await press(bob, id);
    const G = groupId();
    let failed = 0;
    gate = async (who, path, method) => (who === "alice" && method === "GET" && path.startsWith(`/groups/${old}`) && !failed++ ? fail500() : undefined);
    const engine = await tab("alice", alice.browser);
    await engine.open();
    const back = { ...alice, engine };
    expect(failed).toBe(1);
    expect((await meta(back)).groups[G].removing).toEqual([D]);
    await open(back, [A, B, C, D]);
    expect((await meta(back)).groups[G].removing).toEqual([]);
    await engine.channels.receive(S);
    await bob.engine.channels.receive(S);
    expect(await holds(bob)).toEqual([A, B, C, D]);
  });

  it("carries a removal out once the old group is given and shows that it had not gone through", async () => {
    const { alice, bob, dave, old } = await refusedRemoval();
    close();
    resetLimits();
    await open(bob, [A, B, C, D]);
    for (const id of [A, C, D]) await press(bob, id);
    const G = groupId();
    const failed = failsForRemovals(alice.engine, old);
    await open(alice, [A, B, C, D]);
    await alice.engine.channels.receive(S);
    await say(alice, "a secret").catch(() => undefined);
    expect(await opens(dave, "a secret", G)).toBe(false);
    expect(await holds(alice)).toContain(D);
    expect(failed.count).toBeGreaterThan(1);
    // She lets Bob in here, and what he said of Dave is kept. Her device adds nobody on it while the removal is open
    await alice.engine.people.approve(S, B, (await bob.engine.ownIdentity()).key);
    expect((await meta(alice)).groups[G].people[D]).toMatchObject({ how: "in" });
    const more = await further(dave);
    await more.engine.requestJoin(G);
    resetLimits();
    expect((await alice.engine.channels.admit(S)).added).toEqual([]);
    gate = null;
    await alice.engine.voiceKey(G, LOUNGE, S);
    expect((await meta(alice)).groups[G].people[D]).toBeUndefined();
    expect(await holds(alice)).toEqual([A, B, C]);
    await alice.engine.channels.receive(S);
    expect(await opens(dave, "a secret", G)).toBe(false);
  });

  it.each(["after it", "before it", "on a clock a day ahead"])("ends with a press of the same person's on another device only when made after it: %s", async (when) => {
    const { alice, bob, dave } = await refusedRemoval();
    close();
    const laptop = await further(alice);
    resetLimits();
    await open(bob, [A, B, C]);
    for (const id of [A, C]) await press(bob, id);
    await open(alice, [A, B, C]);
    await alice.engine.channels.receive(S);
    await open(laptop, [A, B, C]);
    await laptop.engine.channels.receive(S);
    if (when !== "after it") clock = when === "before it" ? -3_600_000 : 86_400_000;
    expect(await press(laptop, D)).toEqual({ inside: true });
    clock = 0;
    await dave.engine.joinWelcomesNow();
    await alice.engine.channels.receive(S);
    await laptop.engine.channels.receive(S);
    if (when === "after it") expect(await holds(laptop)).toContain(D);
    else expect(await holds(laptop)).not.toContain(D);
  });

  it("takes out somebody refused whom a press that seemed to fail had brought in already", async () => {
    const { alice } = await world();
    const dave = await person("dave");
    says("dave");
    await pressFails(alice);
    await open(alice, [A, B, C, D]);
    expect(await holds(alice)).toContain(D);
    await alice.engine.people.refuse(S, D);
    // Not before the server has taken it: somebody else may have let him in
    expect(await holds(alice)).toContain(D);
    await alice.engine.people.refused(S, D);
    await say(alice, "a secret");
    expect(await opens(dave, "a secret")).toBe(false);
  });

  it("keeps a removal that did not go through in the group that takes the place, also when nobody else is in it yet", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    await dave.engine.joinWelcomesNow();
    await bob.engine.channels.receive(S);
    gate = refusesAlice;
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    gate = null;
    close();
    resetLimits();
    await open(alice, [A, B, C, D]);
    await alice.engine.channels.receive(S);
    await press(alice, B);
    await open(bob, [A, B, C, D]);
    await bob.engine.channels.receive(S);
    await press(bob, A);
    await press(bob, D);
    await alice.engine.channels.receive(S);
    await say(alice, "a secret").catch(() => undefined);
    expect(await opens(dave, "a secret")).toBe(false);
  });

  it("closes the microphone while the server holds the commit of the removal back", async () => {
    const { alice } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    await dave.engine.joinWelcomesNow();
    await alice.engine.channels.receive(S);
    const G = groupId();
    let hear: (s: { type: "removal" }) => void = () => {};
    const said: unknown[] = [];
    const call = { rekey: vi.fn(async () => {}), suspend: vi.fn(async () => {}) };
    const f = new KeyFollower({ enter: async () => ({}) as never, key: (c: string) => alice.engine.voiceKey(G, c, S), subscribe: (l: never) => { hear = l; return () => {}; } } as never, LOUNGE, (h) => said.push(h));
    await f.start();
    f.attach(call as never);
    const page = await tab("alice", alice.browser, () => hear({ type: "removal" }));
    await page.open();
    // The server never answers a commit of hers
    let release = () => {};
    gate = async (who, path, method) => (who === "alice" && method === "POST" && path.endsWith("/commits") ? new Promise<Response>((r) => { release = () => r(refused()); }) : undefined);
    // As EncryptedServerWorkspace.putOut does it
    const out = page.people.putOut(S, D).catch(() => undefined);
    hear({ type: "removal" });
    await new Promise((r) => setTimeout(r, 6000));
    const closed = call.suspend.mock.calls.length > 0 || said.at(-1) != null;
    f.stop();
    release();
    gate = refusesAlice;
    await out;
    expect(closed).toBe(true);
  });

  it("does not remove somebody again whose removal another device carried out, and who was let in again since", async () => {
    const { alice, bob } = await world();
    says("dave");
    const dave = await person("dave");
    await press(alice, D);
    await dave.engine.joinWelcomesNow();
    await bob.engine.channels.receive(S);
    const old = groupId();
    gate = refusesAlice;
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    gate = null;
    // Her page closes. Bob's device takes Dave out
    await bob.engine.removeDevices(old, [dave.deviceId]);
    expect(await holds(bob)).toEqual([A, B, C]);
    close();
    resetLimits();
    await open(bob, [A, B, C, D]);
    for (const id of [A, C, D]) await press(bob, id);
    expect(await holds(bob)).toEqual([A, B, C, D]);
    // She comes back
    const again = await tab("alice", alice.browser);
    await again.open();
    await again.joinWelcomesNow();
    const back = { ...alice, engine: again };
    await open(back, [A, B, C, D]);
    await again.channels.receive(S);
    await open(back, [A, B, C, D]);
    await again.channels.receive(S);
    await bob.engine.channels.receive(S);
    expect(await holds(bob)).toEqual([A, B, C, D]);
  });

  it("holds what a read sends from the outbox to the removal as well, after the page was opened again", async () => {
    const { alice, bob, dave } = await approvedByBob();
    const G = groupId();
    gate = async (who, path, method) => {
      if (who === "alice" && method === "POST" && path === `/groups/${G}/messages`) throw new TypeError("network");
    };
    await say(alice, "a secret").catch(() => undefined);
    await say(alice, "second secret").catch(() => undefined);
    gate = refusesAlice;
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    await dave.engine.requestJoin(G);
    const again = await tab("alice", alice.browser);
    let raced = 0;
    gate = async (who, path, method) => {
      if (who === "alice" && method === "POST" && path === `/groups/${G}/messages` && !raced++) {
        resetLimits();
        expect((await bob.engine.channels.admit(S)).added).toEqual([dave.deviceId]);
      }
      return refusesAlice(who, path, method);
    };
    await again.channels.receive(S);
    expect(raced).toBeGreaterThan(0);
    await again.channels.receive(S);
    expect(await opens(dave, "secret")).toBe(false);
  });

  it("takes an identity accepted without comparing for a stranger in the next group, when that comes afterwards", async () => {
    const { alice } = await world();
    const evil = await takeOver("bob");
    await alice.engine.acceptKeyChange(B, (await alice.engine.contact(B)).identityKey);
    await alice.engine.channels.receive(S);
    close();
    resetLimits();
    const fake = (await evil.engine.createGroup(S)).groupId;
    obedient(evil);
    await evil.engine.addDevices(fake, A);
    await open(alice);
    await evil.engine.people.tell(S, fake);
    await alice.engine.channels.receive(S);
    await say(alice, "a secret").catch(() => undefined);
    expect(await opens(evil, "a secret", fake)).toBe(false);
  });

  it("leaves nobody with an approval when the page closes in the middle of a refusal", async () => {
    const { alice, bob } = await world();
    await bob.engine.people.approve(S, A, (await alice.engine.ownIdentity()).key);
    const G = groupId();
    const dave = await person("dave");
    says("dave");
    await pressFails(alice);
    await alice.engine.people.tell(S, G);
    await bob.engine.channels.receive(S);
    expect((await meta(bob)).groups[G].people[D]).toMatchObject({ how: "approved" });
    // Nothing after the first step
    expect(await alice.engine.withdrawPerson(G, D, { refused: true })).toBe(true);
    const again = await tab("alice", alice.browser);
    await again.open();
    await again.channels.receive(S);
    await bob.engine.channels.receive(S);
    expect((await meta(bob)).groups[G].people[D]).toBeUndefined();
    resetLimits();
    await dave.engine.requestJoin(G);
    expect((await bob.engine.channels.admit(S)).added).toEqual([]);
  });

  it("does not send an approval from the outbox after a removal the server refused, for somebody with no device in the group", async () => {
    const { alice, bob } = await world();
    await bob.engine.people.approve(S, A, (await alice.engine.ownIdentity()).key);
    const G = groupId();
    says("dave");
    await person("dave");
    await pressFails(alice);
    gate = async (who, path, method) => (who === "alice" && method === "POST" && path === `/groups/${G}/messages` ? fail500() : undefined);
    await alice.engine.people.tell(S, G);
    gate = refusesAlice;
    await alice.engine.people.putOut(S, D).catch(() => undefined);
    await alice.engine.channels.receive(S);
    await bob.engine.channels.receive(S);
    expect((await meta(bob)).groups[G].people[D]).toBeUndefined();
  });
});
