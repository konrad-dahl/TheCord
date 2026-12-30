// @vitest-environment node
// The server's rules on the encrypted messages of a server, on the real wasm engine and the real /api/e2ee routes (the in-memory
// database, only the session faked): read-only and time-outs on the send route, the removal any member's device makes so that a
// departure holds nobody up, what a message that does have to wait looks like and how it goes later, and the moderation ladder a
// delete follows on each receiving device.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, noise, people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser, openApproved, approve } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { ApiError, E2eeApi } from "@/lib/e2ee/api";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { Vault } from "@/lib/e2ee/vault";
import { PostRefusedError } from "@/lib/e2ee/errors";
import { encodeBody, sealEnvelope, type Body } from "@/lib/e2ee/dm-protocol";
import * as messageRoute from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as commitRoute from "@/app/api/e2ee/groups/[groupId]/commits/route";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const S = "5ca1e100-0000-4000-8000-000000000002";
const GENERAL = "general-channel";
const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;
const D = people.dave.id;
const ROLES = { [A]: "OWNER", [B]: "MODERATOR", [C]: "GUEST", [D]: "GUEST" };
const NO_POSTING = "You do not have permission to post in this server";

const browsers: Partial<Record<Who, Browser>> = {};

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  for (const key of Object.keys(browsers)) delete browsers[key as Who];
  db.current.tables.member.rows.push(
    { id: "m1", userId: A, serverId: S, role: "OWNER" },
    { id: "m2", userId: B, serverId: S, role: "MODERATOR" },
    { id: "m3", userId: C, serverId: S, role: "GUEST" },
    { id: "m4", userId: D, serverId: S, role: "GUEST" },
  );
  db.current.tables.channel.rows.push({ id: GENERAL, serverId: S, name: "general", isPrivate: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function device(who: Who): Promise<E2eeEngine> {
  const browser = (browsers[who] ??= newBrowser());
  return Engine.create({ enabled: true, profile: who, Mls: await loadModule(), store: browser.store, vault: new Vault(browser.keys), locks: browser.locks, api: new E2eeApi(routeFetch(who)) });
}

/** Alice (owner), Bob (moderator) and Carol (guest) have a device each and are in the server's group. */
async function world() {
  const a = await device("alice");
  const b = await device("bob");
  const c = await device("carol");
  for (const engine of [a, b, c]) await provision(engine);
  const { groupId } = await openApproved(a, S, [A, B, C]);
  await b.channels.open(S);
  await c.channels.open(S);
  before = db.current.tables.e2eeMessage.rows.length;
  return { a, b, c, groupId: groupId! };
}

/** Dave gets a device and Alice's admits it. */
async function addDave(a: E2eeEngine) {
  const d = await device("dave");
  await provision(d);
  await d.channels.open(S);
  await approve(a, await a.channels.groupOf(S), D);
  await a.channels.admit(S);
  before = db.current.tables.e2eeMessage.rows.length;
  return d;
}

const leave = (userId: string) => {
  const t = db.current.tables.member;
  t.rows = t.rows.filter((m) => m.userId !== userId);
};
const readOnly = (isRestricted: boolean) => {
  db.current.tables.server.rows = [{ id: S, isRestricted }];
};
const timeOut = (userId: string, minutes = 10) => db.current.tables.timeout.rows.push({ serverId: S, userId, reason: "cool down", until: new Date(Date.now() + minutes * 60_000) });
const lift = () => (db.current.tables.timeout.rows = []);
/** The group takes no commit for now, as when the server is rate limiting. */
const noCommits = () => vi.spyOn(E2eeApi.prototype, "postCommit").mockRejectedValue(new ApiError(429, { error: "Too many" }, "POST commits"));

const texts = (list: { text: string }[]) => list.map((m) => m.text);
const read = async (engine: E2eeEngine) => {
  await engine.channels.receive(S, { roles: ROLES });
  return texts(await engine.channels.messages(S, GENERAL));
};

/** One message put to the route as it is, from a person's device in the group. */
async function post(who: Who, groupId: string, clientId: string = randomUUID()) {
  const userId = people[who].id;
  const deviceId = db.current.tables.e2eeGroupMember.rows.find((r) => r.groupId === groupId && r.userId === userId)!.deviceId;
  const epoch = Number(db.current.tables.e2eeGroup.rows.find((g) => g.id === groupId)!.epoch);
  return call(messageRoute.POST, who, {
    method: "POST",
    url: `http://localhost/api/e2ee/groups/${groupId}/messages`,
    params: { groupId },
    headers: { origin: "http://localhost" },
    body: { deviceId, epoch, clientId, ciphertext: b64(noise(64)) },
  });
}
/** The messages stored since the group was set up: letting somebody in says so to the group, which is a message too. */
let before = 0;
const stored = () => db.current.tables.e2eeMessage.rows.length - before;

describe("the encrypted message route of a server's group", () => {
  it("refuses a guest of a read-only server, and takes the owner's and a moderator's", async () => {
    const { groupId } = await world();
    readOnly(true);
    const refused = await post("carol", groupId);
    expect(refused.status).toBe(403);
    expect(refused.data).toEqual({ error: NO_POSTING });
    expect(stored()).toBe(0);
    expect((await post("alice", groupId)).status).toBe(201);
    expect((await post("bob", groupId)).status).toBe(201);
    readOnly(false);
    expect((await post("carol", groupId)).status).toBe(201);
  });

  it("refuses a person who is timed out, saying until when and why, and takes them again when it has passed", async () => {
    const { groupId } = await world();
    timeOut(C);
    const refused = await post("carol", groupId);
    expect(refused.status).toBe(403);
    expect(refused.data).toMatchObject({ error: "timed_out", reason: "cool down", until: expect.any(String) });
    expect(stored()).toBe(0);
    expect((await post("bob", groupId)).status).toBe(201);
    lift();
    timeOut(C, -1);
    expect((await post("carol", groupId)).status).toBe(201);
  });

  it("answers for a message it stored before the time-out when the device says it again", async () => {
    const { groupId } = await world();
    const clientId = randomUUID();
    const first = await post("carol", groupId, clientId);
    timeOut(C);
    const again = await post("carol", groupId, clientId);
    expect(again.status).toBe(200);
    expect(again.data).toEqual(first.data);
    expect(stored()).toBe(1);
  });

  it("leaves a refused message out of the queue: the device still reads, and its next message is not stuck behind it", async () => {
    const { a, c } = await world();
    readOnly(true);
    await a.channels.send(S, GENERAL, { text: "an announcement" });
    await expect(c.channels.send(S, GENERAL, { text: "may I" })).rejects.toBeInstanceOf(PostRefusedError);
    expect(await read(c)).toEqual(["an announcement"]);
    readOnly(false);
    expect((await c.channels.send(S, GENERAL, { text: "thank you" })).queued).toBe(false);
    expect(await read(a)).toEqual(["an announcement", "thank you"]);
    expect(await read(c)).toEqual(["an announcement", "thank you"]);
  });
});

describe("a person who leaves", () => {
  const owed = async (groupId: string) =>
    db.current.tables.e2eeGroupMember.rows.filter((r) => r.groupId === groupId && !db.current.tables.member.rows.some((m) => m.userId === r.userId)).length;

  it("holds nobody up: a guest's next message goes, with no owner's or moderator's device there", async () => {
    const { a, c, groupId } = await world();
    const d = await addDave(a);
    await c.channels.receive(S);
    leave(D);
    const sent = await c.channels.send(S, GENERAL, { text: "still heard" });
    expect(sent.queued).toBe(false);
    expect(await owed(groupId)).toBe(0);
    expect(await read(a)).toEqual(["still heard"]);
    await expect(d.channels.receive(S)).rejects.toThrow();
  });

  it("holds nobody up when their device joined after this one last looked", async () => {
    const { a, c, groupId } = await world();
    await addDave(a);
    leave(D);
    expect((await c.channels.send(S, GENERAL, { text: "never met them" })).queued).toBe(false);
    expect(await owed(groupId)).toBe(0);
    expect(await read(a)).toEqual(["never met them"]);
  });

  it("is all a guest's device may take out: not somebody who still belongs, alone or along with them", async () => {
    const { a, groupId } = await world();
    await addDave(a);
    leave(D);
    const idOf = (userId: string) => db.current.tables.e2eeGroupMember.rows.find((r) => r.userId === userId)!.deviceId as string;
    const epoch = Number(db.current.tables.e2eeGroup.rows[0].epoch);
    const remove = (removes: string[]) =>
      call(commitRoute.POST, "carol", {
        method: "POST",
        url: `http://localhost/api/e2ee/groups/${groupId}/commits`,
        params: { groupId },
        headers: { origin: "http://localhost" },
        body: { deviceId: idOf(C), epoch, commit: b64(noise(200)), removes },
      });
    expect((await remove([idOf(B)])).status).toBe(403);
    expect((await remove([idOf(D), idOf(B)])).status).toBe(403);
    expect(Number(db.current.tables.e2eeGroup.rows[0].epoch)).toBe(epoch);
  });
});

describe("a message that has to wait", () => {
  it("is listed as waiting on its writer's device only, and reads as theirs once it has gone", async () => {
    const { a, c } = await world();
    await addDave(a);
    leave(D);
    const refused = noCommits();

    const sent = await c.channels.send(S, GENERAL, { text: "are you there" });
    expect(sent).toMatchObject({ queued: true, message: { text: "are you there", mine: true, waiting: true } });
    await c.channels.receive(S);
    expect(await c.channels.messages(S, GENERAL)).toMatchObject([{ text: "are you there", waiting: true }]);
    expect(await read(a)).toEqual([]);
    expect(stored()).toBe(0);

    refused.mockRestore();
    expect((await c.channels.receive(S)).channels).toEqual([GENERAL]);
    const mine = await c.channels.messages(S, GENERAL);
    expect(texts(mine)).toEqual(["are you there"]);
    expect(mine[0]).toMatchObject({ mine: true });
    expect(mine[0].waiting).toBeUndefined();
    expect(await read(a)).toEqual(["are you there"]);
    // and nothing of it is left to send again
    expect(await read(c)).toEqual(["are you there"]);
    expect(stored()).toBe(1);
  });

  it("goes ahead of the next one, and both read back in the order they were written", async () => {
    const { a, c } = await world();
    await addDave(a);
    leave(D);
    const refused = noCommits();
    await c.channels.send(S, GENERAL, { text: "first" });
    refused.mockRestore();
    expect((await c.channels.send(S, GENERAL, { text: "second" })).queued).toBe(false);
    expect(texts(await c.channels.messages(S, GENERAL))).toEqual(["first", "second"]);
    expect(await read(a)).toEqual(["first", "second"]);
  });

  it("goes on waiting while its writer is timed out, and goes when the time-out has ended", async () => {
    const { a, c } = await world();
    await addDave(a);
    leave(D);
    const refused = noCommits();
    await c.channels.send(S, GENERAL, { text: "written before the time-out" });
    refused.mockRestore();
    timeOut(C);
    await c.channels.receive(S);
    expect(await c.channels.messages(S, GENERAL)).toMatchObject([{ waiting: true }]);
    expect(stored()).toBe(0);
    lift();
    expect(await read(c)).toEqual(["written before the time-out"]);
    expect(await read(a)).toEqual(["written before the time-out"]);
  });
});

describe("a delete", () => {
  /** A signed delete sent as it is, past every check of the sender's own device. */
  async function forceDelete(engine: E2eeEngine, groupId: string, id: string) {
    const bytes = encodeBody({ k: "del", id, ts: Date.now(), ch: GENERAL } as Body);
    const { userId, signature } = await engine.attest(groupId, bytes);
    await engine.send(groupId, sealEnvelope(userId, bytes, signature));
  }

  /** One message from each of the three, read by all of them. */
  async function threeMessages() {
    const all = await world();
    const ids = {
      alice: (await all.a.channels.send(S, GENERAL, { text: "from Alice" })).message!.id,
      bob: (await all.b.channels.send(S, GENERAL, { text: "from Bob" })).message!.id,
      carol: (await all.c.channels.send(S, GENERAL, { text: "from Carol" })).message!.id,
    };
    for (const engine of [all.a, all.b, all.c]) await read(engine);
    return { ...all, ids };
  }

  it("by a moderator takes nothing of the owner's, whatever the moderator's device signs", async () => {
    const { a, b, c, groupId, ids } = await threeMessages();
    await expect(b.channels.remove(S, GENERAL, ids.alice, ROLES)).rejects.toThrow(/above the sender/);
    await forceDelete(b, groupId, ids.alice);
    for (const engine of [a, b, c]) expect(await read(engine)).toContain("from Alice");
  });

  it("follows the ladder downwards: a moderator a guest's, the owner a moderator's", async () => {
    const { a, b, c, ids } = await threeMessages();
    await b.channels.remove(S, GENERAL, ids.carol, ROLES);
    await a.channels.remove(S, GENERAL, ids.bob, ROLES);
    for (const engine of [a, b, c]) expect(await read(engine)).toEqual(["from Alice"]);
  });

  it("by a guest takes nothing of anyone else's", async () => {
    const { a, c, groupId, ids } = await threeMessages();
    await forceDelete(c, groupId, ids.bob);
    expect(await read(a)).toContain("from Bob");
  });
});
