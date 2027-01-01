// @vitest-environment node
// A server is switched to end-to-end encryption and goes on being used: a file is attached, a channel is made, channels and the
// server are renamed, and a member is removed. The whole path, on the real wasm engine and the real routes (the switch, the files,
// the names, the members and /api/e2ee) over one in-memory database, with only the session and the second-factor gate faked. What
// the owner's page does when somebody has left is `renewServerNames`, the function the page itself calls.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSwitchedDb } from "./fake-switched-db";
import { call, people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser, openApproved, saysWhose, approve } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { E2eeApi, type Fetch } from "@/lib/e2ee/api";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { Vault } from "@/lib/e2ee/vault";
import { HttpFileTransport } from "@/lib/e2ee/dm-http";
import { fromB64u, toB64u } from "@/lib/e2ee/bytes";
import { sealName, versionOf } from "@/lib/e2ee/names";
import { readyToName, renewServerNames } from "@/lib/server-names";

import * as cutover from "@/app/api/servers/[id]/e2ee/route";
import * as switching from "@/app/api/servers/[id]/e2ee/switch/route";
import * as serverOne from "@/app/api/servers/[id]/route";
import * as channelList from "@/app/api/servers/[id]/channels/route";
import * as channelOne from "@/app/api/servers/[id]/channels/[channelId]/route";
import * as upload from "@/app/api/servers/[id]/channels/[channelId]/attachments/route";
import * as fileOne from "@/app/api/attachments/[id]/route";
import * as fileSent from "@/app/api/attachments/[id]/sent/route";
import * as memberOne from "@/app/api/servers/[id]/members/[memberId]/route";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-switched-db").createFakeSwitchedDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: vi.fn(async () => session.person),
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const S = "11111111-1111-4111-8111-111111111111";
const GENERAL = "c0000000-0000-4000-8000-000000000001";
const PLANS = "c0000000-0000-4000-8000-000000000002";
const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;

const ROUTES: { pattern: RegExp; names: string[]; module: Record<string, unknown> }[] = [
  { pattern: /^\/api\/servers\/([^/]+)\/e2ee$/, names: ["id"], module: cutover },
  { pattern: /^\/api\/servers\/([^/]+)\/e2ee\/switch$/, names: ["id"], module: switching },
  { pattern: /^\/api\/servers\/([^/]+)$/, names: ["id"], module: serverOne },
  { pattern: /^\/api\/servers\/([^/]+)\/channels$/, names: ["id"], module: channelList },
  { pattern: /^\/api\/servers\/([^/]+)\/channels\/([^/]+)$/, names: ["id", "channelId"], module: channelOne },
  { pattern: /^\/api\/servers\/([^/]+)\/channels\/([^/]+)\/attachments$/, names: ["id", "channelId"], module: upload },
  { pattern: /^\/api\/attachments\/([^/]+)$/, names: ["id"], module: fileOne },
  { pattern: /^\/api\/attachments\/([^/]+)\/sent$/, names: ["id"], module: fileSent },
  { pattern: /^\/api\/servers\/([^/]+)\/members\/([^/]+)$/, names: ["id", "memberId"], module: memberOne },
];

/** A `fetch` that hands each request under /api/servers and /api/attachments to the real route, as `who`. */
function serverFetch(who: Who): Fetch {
  return async (input, init) => {
    const url = new URL(input, "http://localhost");
    const method = init?.method ?? "GET";
    for (const route of ROUTES) {
      const match = route.pattern.exec(url.pathname);
      if (!match || !route.module[method]) continue;
      const result = await call(route.module[method], who, {
        method,
        url: url.href,
        params: Object.fromEntries(route.names.map((n, i) => [n, match[i + 1]])),
        headers: { origin: "http://localhost" },
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
        ...(init?.body instanceof Uint8Array ? { raw: init.body } : {}),
      });
      if (Buffer.isBuffer(result.data)) return new Response(new Uint8Array(result.data), { status: result.status });
      return new Response(JSON.stringify(result.data), { status: result.status, headers: { "content-type": "application/json" } });
    }
    throw new Error(`no route for ${method} ${url.pathname}`);
  };
}

/** One request with a JSON body: the status and the answer. */
async function send(who: Who, method: string, path: string, body?: unknown) {
  const res = await serverFetch(who)(path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: await res.json() };
}

let dir: string;
const browsers: Record<string, Browser> = {};

/** A person's device on the real routes, files included. `browser` names a second device of the same person. */
async function device(who: Who, browser: string = who): Promise<E2eeEngine> {
  const b = (browsers[browser] ??= newBrowser());
  return Engine.create({ enabled: true, profile: browser, Mls: await loadModule(), store: b.store, vault: new Vault(b.keys), locks: b.locks, api: new E2eeApi(routeFetch(who)), files: new HttpFileTransport(serverFetch(who)) });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-switched-"));
  vi.stubEnv("UPLOADS_DIR", dir);
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current = createFakeSwitchedDb();
  for (const key of Object.keys(browsers)) delete browsers[key];
  db.current.users.push(...Object.values(people));
  db.current.servers.push({ id: S, name: "Konrad's secret club", nameSealed: null, ownerId: A, isRestricted: false, e2eeEnabledAt: null, legacyPurgedAt: null, description: null, iconId: null, requireApproval: false, createdAt: new Date() });
  db.current.tables.member.rows.push({ id: "m-alice", userId: A, serverId: S, role: "OWNER" }, { id: "m-bob", userId: B, serverId: S, role: "MODERATOR" }, { id: "m-carol", userId: C, serverId: S, role: "GUEST" });
  db.current.tables.channel.rows.push(
    { id: GENERAL, serverId: S, name: "general", nameSealed: null, position: 0, isPrivate: false, kind: "TEXT", topic: null, createdAt: new Date(1) },
    { id: PLANS, serverId: S, name: "weekend-plans", nameSealed: null, position: 1, isPrivate: false, kind: "TEXT", topic: null, createdAt: new Date(2) },
  );
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const serverRow = () => db.current.servers[0];
const channelRow = (id: string) => db.current.tables.channel.rows.find((c) => c.id === id)!;
const sealedOf = (row: { nameSealed: Buffer }) => Buffer.from(row.nameSealed).toString("base64url");
const listed = () => db.current.tables.channel.rows.map((c) => ({ id: c.id as string, name: c.name as string, nameSealed: sealedOf(c as never) }));
const namesOn = async (engine: E2eeEngine) => ({
  server: await engine.names.serverName(S, sealedOf(serverRow() as never)),
  channels: (await engine.names.channelNames(S, listed())).map((n) => n.name),
});
const versions = () => [serverRow(), ...db.current.tables.channel.rows].map((row) => versionOf(fromB64u(sealedOf(row as never))));

/**
 * The server with a device each for its three people, switched the way the page of the server does it: the owner's device makes the
 * group and the name key, sends the key, reads the names to seal and sends them sealed.
 */
async function switched() {
  const alice = await device("alice");
  const bob = await device("bob");
  const carol = await device("carol");
  for (const engine of [alice, bob, carol]) await provision(engine);
  const { groupId } = await openApproved(alice, S, [A, B, C]);
  await bob.channels.open(S);
  await carol.channels.open(S);
  await alice.names.createKey(S);
  await alice.names.publishKey(groupId!, S);
  const read = await send("alice", "GET", `/api/servers/${S}/e2ee`);
  const names = await alice.names.switchNames(read.body.names.server, read.body.names.channels);
  expect((await send("alice", "POST", `/api/servers/${S}/e2ee/switch`, { emptyOnly: true, names })).status).toBe(200);
  await bob.names.receiveKeys(groupId!, S);
  await carol.names.receiveKeys(groupId!, S);
  return { alice, bob, carol, groupId: groupId! };
}

/** Another device of the owner, approved by the first and asking into the server's group; an admin's device still admits it. */
async function secondDevice(first: E2eeEngine): Promise<E2eeEngine> {
  const laptop = await device("alice", "alice-second");
  await laptop.open();
  const request = await laptop.requestEnrolment();
  await first.approveEnrolment(request.code);
  await laptop.completeEnrolment();
  await laptop.channels.open(S);
  return laptop;
}

/** What the owner's page does when the group or the names changed. */
const renew = (engine: E2eeEngine, groupId: string, fetch: Fetch = serverFetch("alice")) => renewServerNames({ serverId: S, groupId, names: engine.names, fetch });

/** A file in a channel: encrypted on the sender's device, uploaded, named by an encrypted message. */
async function attach(from: E2eeEngine, channelId: string, text: string) {
  const ref = await from.channels.attach(S, channelId, "quarterly-plan.pdf", "application/pdf", new TextEncoder().encode(text));
  const message = (await from.channels.send(S, channelId, { text: "the plan", files: [ref] })).message!;
  return { ref, message };
}

async function opens(engine: E2eeEngine, messageId: string) {
  await engine.channels.receive(S);
  return new TextDecoder().decode((await engine.channels.download(S, messageId, 0)).data);
}

describe("a server switched to end-to-end encryption", () => {
  it("takes a file, a new channel and new names, and changes the name key when a member is removed", async () => {
    const { alice, bob, carol, groupId } = await switched();
    expect(versions()).toEqual([1, 1, 1]);

    // A file
    const first = await attach(alice, GENERAL, "what we plan for spring");
    expect(db.current.attachments).toHaveLength(1);
    expect(db.current.attachments[0]).toMatchObject({ e2ee: true, channelId: GENERAL });
    expect(await opens(bob, first.message.id)).toBe("what we plan for spring");

    // A channel is renamed, the server is renamed and a channel is made, each name sealed on the owner's device
    expect((await send("alice", "PATCH", `/api/servers/${S}/channels/${PLANS}`, { sealedName: await alice.names.seal(S, "channel", PLANS, "autumn-plans") })).status).toBe(200);
    expect((await send("alice", "PATCH", `/api/servers/${S}`, { sealedName: await alice.names.seal(S, "server", S, "The hidden club") })).status).toBe(200);
    const added = randomUUID();
    expect((await send("alice", "POST", `/api/servers/${S}/channels`, { id: added, sealedName: await alice.names.seal(S, "channel", added, "budget-talk") })).status).toBe(201);
    expect(await namesOn(bob)).toEqual({ server: "The hidden club", channels: ["general", "autumn-plans", "budget-talk"] });
    expect(await namesOn(carol)).toEqual({ server: "The hidden club", channels: ["general", "autumn-plans", "budget-talk"] });

    // Nobody has left: the owner's page changes nothing
    const before = versions();
    await renew(alice, groupId);
    expect(await alice.names.rotateIfDue(groupId, S)).toBe(false);
    expect(versions()).toEqual(before);

    // Carol is removed; the owner's device takes her out of the group and the page renews the names
    expect((await send("alice", "DELETE", `/api/servers/${S}/members/m-carol`)).status).toBe(200);
    await alice.applyRemovals(groupId);
    await renew(alice, groupId);
    expect(versions()).toEqual([2, 2, 2, 2]);

    // Who stayed reads the names under the new key
    await bob.names.receiveKeys(groupId, S);
    expect(await namesOn(bob)).toEqual({ server: "The hidden club", channels: ["general", "autumn-plans", "budget-talk"] });
    // Who left has the old key only, and is given nothing more
    await carol.names.receiveKeys(groupId, S).catch(() => undefined);
    expect(await namesOn(carol)).toEqual({ server: null, channels: [null, null, null] });

    // Files and renames go on under the new key
    const second = await attach(bob, PLANS, "after she left");
    expect(await opens(alice, second.message.id)).toBe("after she left");
    expect((await send("alice", "PATCH", `/api/servers/${S}/channels/${GENERAL}`, { sealedName: await alice.names.seal(S, "channel", GENERAL, "lobby") })).status).toBe(200);
    expect(versionOf(fromB64u(sealedOf(channelRow(GENERAL) as never)))).toBe(2);

    // And the database names nothing
    const dump = db.current.dump().toLowerCase();
    for (const word of ["secret club", "hidden club", "weekend", "autumn", "budget", "lobby", "quarterly-plan", "what we plan", "after she left"]) expect(dump, word).not.toContain(word);
  });

  it("changes the key when a member left and a moderator's device took them out while the owner was away", async () => {
    const { bob, groupId } = await switched();
    expect((await send("carol", "DELETE", `/api/servers/${S}/members/m-carol`)).status).toBe(200);
    await bob.applyRemovals(groupId);
    expect(versions()).toEqual([1, 1, 1]);

    // The owner opens the server later, on a page that has seen none of it
    const alice = await device("alice");
    await openApproved(alice, S, [A, B]);
    await renew(alice, groupId);
    expect(versions()).toEqual([2, 2, 2]);
    await bob.names.receiveKeys(groupId, S);
    expect(await namesOn(bob)).toEqual({ server: "Konrad's secret club", channels: ["general", "weekend-plans"] });
    // Once is enough: the next look changes nothing
    const sealed = sealedOf(serverRow() as never);
    await renew(alice, groupId);
    expect(sealedOf(serverRow() as never)).toBe(sealed);
  });

  it("replaces a key it was only sent, on a new device of the owner that never saw who left", async () => {
    const { alice, bob, groupId } = await switched();
    await send("carol", "DELETE", `/api/servers/${S}/members/m-carol`);
    await bob.applyRemovals(groupId);
    // The new device joins after she is gone, and a moderator's device, whose person has confirmed the owner, admits it and sends it the
    // key of the time
    const laptop = await secondDevice(alice);
    await saysWhose(alice, S, groupId, bob);
    expect((await bob.admitPending(groupId)).added).toEqual([]);
    await approve(bob, groupId, people.alice.id);
    await bob.admitPending(groupId);
    await laptop.joinWelcomesNow();
    await bob.names.publishKey(groupId, S);

    await renew(laptop, groupId);
    expect(versions()).toEqual([2, 2, 2]);
    await bob.names.receiveKeys(groupId, S);
    expect(await namesOn(bob)).toEqual({ server: "Konrad's secret club", channels: ["general", "weekend-plans"] });
    // Once: it made this one itself
    await renew(laptop, groupId);
    expect(versions()).toEqual([2, 2, 2]);
  });

  it("finishes sealing the names again when the first try was cut off", async () => {
    const { alice, bob, groupId } = await switched();
    await send("alice", "DELETE", `/api/servers/${S}/members/m-carol`);
    await alice.applyRemovals(groupId);
    const real = serverFetch("alice");
    let patches = 0;
    const cut: Fetch = async (input, init) => {
      if (init?.method === "PATCH" && ++patches > 1) throw new TypeError("the network went");
      return real(input, init);
    };
    await expect(renew(alice, groupId, cut)).rejects.toThrow("the network went");
    expect(versions().filter((v) => v === 2)).toHaveLength(1);
    // The key went into the group before the first name, and a further try does not send it again: the page hears its own
    // message and comes back here, so that would not end while the name cannot be saved
    const stored = db.current.tables.e2eeMessage.rows.length;
    await expect(renew(alice, groupId, cut)).rejects.toThrow("the network went");
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(stored);
    await renew(alice, groupId);
    expect(versions()).toEqual([2, 2, 2]);
    await bob.names.receiveKeys(groupId, S);
    expect(await namesOn(bob)).toEqual({ server: "Konrad's secret club", channels: ["general", "weekend-plans"] });
  });

  describe("with the owner back on a device that was never sent the key", () => {
    /** The owner's laptop is in the group; the key was sent before it came, so only the other devices hold it. */
    async function back() {
      const world = await switched();
      const laptop = await secondDevice(world.alice);
      await world.alice.admitPending(world.groupId);
      await laptop.joinWelcomesNow();
      return { ...world, laptop };
    }
    const ready = (engine: E2eeEngine, groupId: string) => readyToName({ serverId: S, groupId, names: engine.names, fetch: serverFetch("alice") });
    const rename = async (engine: E2eeEngine, path: string, kind: "server" | "channel", id: string, name: string) =>
      expect((await send("alice", "PATCH", path, { sealedName: await engine.names.seal(S, kind, id, name) })).status).toBe(200);

    it("makes a key newer than the lost one, and the group opens what is named under it", async () => {
      const { laptop, bob, groupId } = await back();
      expect(await namesOn(laptop)).toEqual({ server: null, channels: [null, null] });
      await expect(laptop.names.seal(S, "server", S, "Garden club again")).rejects.toThrow("holds no key");

      await ready(laptop, groupId);
      await rename(laptop, `/api/servers/${S}`, "server", S, "Garden club again");
      expect(versions()).toEqual([2, 1, 1]);
      expect(await namesOn(laptop)).toEqual({ server: "Garden club again", channels: [null, null] });
      await bob.names.receiveKeys(groupId, S);
      expect(await namesOn(bob)).toEqual({ server: "Garden club again", channels: ["general", "weekend-plans"] });

      // The next name goes under the same key
      const first = listed()[0].id;
      await ready(laptop, groupId);
      await rename(laptop, `/api/servers/${S}/channels/${first}`, "channel", first, "welcome");
      expect(versions()).toEqual([2, 2, 1]);
      expect((await namesOn(laptop)).channels).toEqual(["welcome", null]);
    });

    it("gets the old names too when a device that holds the old key turns up", async () => {
      const { alice, laptop, groupId } = await back();
      await ready(laptop, groupId);
      await rename(laptop, `/api/servers/${S}`, "server", S, "Garden club again");
      await renew(alice, groupId);
      expect(versions()).toEqual([2, 2, 2]);
      expect(await namesOn(laptop)).toEqual({ server: "Garden club again", channels: ["general", "weekend-plans"] });
    });

    it("takes a key that waits in the group, and the old names open", async () => {
      const { alice, laptop, groupId } = await back();
      await alice.names.publishKey(groupId, S);
      await ready(laptop, groupId);
      expect((await namesOn(laptop)).server).toBe("Konrad's secret club");
    });

    it("sends the new key at the next try when the first could not", async () => {
      const { laptop, bob, groupId } = await back();
      const refused = vi.spyOn(laptop.names, "publishKey").mockRejectedValueOnce(new Error("the network went"));
      await expect(ready(laptop, groupId)).rejects.toThrow("the network went");
      await ready(laptop, groupId);
      expect(refused).toHaveBeenCalledTimes(2);
      await ready(laptop, groupId);
      expect(refused).toHaveBeenCalledTimes(2);
      await rename(laptop, `/api/servers/${S}`, "server", S, "Garden club again");
      await bob.names.receiveKeys(groupId, S);
      expect((await namesOn(bob)).server).toBe("Garden club again");
    });

    it("makes none after a name whose version is out of range", async () => {
      const { laptop } = await back();
      const name = toB64u(await sealName(new Uint8Array(32), 1_000_000, "server", S, "Too far"));
      await expect(laptop.names.replaceLostKey(S, { server: name, channels: [] })).rejects.toThrow("out of range");
      expect(await laptop.names.hasKey(S)).toBe(false);
    });
  });

  it("ends with one key everybody opens when two devices of the owner change it at the same time", async () => {
    const world = await switched();
    const { alice, bob, groupId } = world;
    // A second device of the owner, added to the server's group and sent the key
    const laptop = await secondDevice(alice);
    await alice.admitPending(groupId);
    await laptop.joinWelcomesNow();
    await alice.names.publishKey(groupId, S);
    await laptop.names.receiveKeys(groupId, S);

    await send("alice", "DELETE", `/api/servers/${S}/members/m-carol`);
    await alice.applyRemovals(groupId);
    await laptop.receive(groupId);
    // Both decide before either has heard the other
    expect(await alice.names.rotateIfDue(groupId, S)).toBe(true);
    expect(await laptop.names.rotateIfDue(groupId, S)).toBe(true);
    await alice.names.publishKey(groupId, S);
    await laptop.names.publishKey(groupId, S);
    await renew(alice, groupId);
    await renew(laptop, groupId);
    await renew(alice, groupId);

    for (const engine of [alice, laptop, bob]) {
      await engine.names.receiveKeys(groupId, S);
      expect(await namesOn(engine)).toEqual({ server: "Konrad's secret club", channels: ["general", "weekend-plans"] });
    }
    // What either seals now, the other opens
    for (const [from, to] of [[alice, laptop], [laptop, alice]]) {
      expect(await to.names.serverName(S, await from.names.seal(S, "server", S, "Same key"))).toBe("Same key");
    }
  });
});
