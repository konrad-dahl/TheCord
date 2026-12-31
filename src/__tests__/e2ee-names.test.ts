// @vitest-environment node
// The names of a server on end-to-end encryption, on the real engine and the real /api/e2ee routes over the in-memory database
// (the cut-over card; D-0417, D-0423): names are sealed on a device and opened on another, the channel list, the card of a server and
// the search by name work on the opened values, a name moved to another row is refused, the key reaches a member only from an admin
// of the group and a member who joins later after it is sent again, and what the database holds names nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { newBrowser, openTab, provision, type Browser, approve } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { E2eeApi } from "@/lib/e2ee/api";
import { NameError, ServerNames, openName, sealName, versionOf } from "@/lib/e2ee/names";
import { fromB64u, toB64u } from "@/lib/e2ee/bytes";
import { openInviteCard } from "@/lib/e2ee/invite";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const SERVER = "11111111-1111-4111-8111-111111111111";
const CHANNELS = [
  { id: "c0000000-0000-4000-8000-000000000001", name: "general" },
  { id: "c0000000-0000-4000-8000-000000000002", name: "weekend-plans" },
  { id: "c0000000-0000-4000-8000-000000000003", name: "åre-trip" },
];

const browsers: Record<string, Browser> = {};
const tabs: Record<string, ReturnType<typeof openTab>> = {};
const tab = (who: Who) =>
  (tabs[who] ??= (async () => {
    const engine = await openTab((browsers[who] ??= newBrowser()), routeFetch(who), { profile: who });
    await provision(engine);
    return engine;
  })());
const namesOf = async (who: Who) => new ServerNames(await tab(who), new E2eeApi(routeFetch(who)));

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  for (const key of Object.keys(browsers)) delete browsers[key];
  for (const key of Object.keys(tabs)) delete tabs[key];
  db.current.tables.member.rows.push(
    { id: "m1", userId: people.alice.id, serverId: SERVER, role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: SERVER, role: "MODERATOR" },
    { id: "m3", userId: people.carol.id, serverId: SERVER, role: "GUEST" },
    { id: "m4", userId: people.dave.id, serverId: SERVER, role: "GUEST" },
  );
});
afterEach(() => vi.unstubAllEnvs());

/** The owner's device makes the group of the server, makes the key and the names, and sends the key into the group. */
async function owned() {
  const alice = await tab("alice");
  const aliceNames = await namesOf("alice");
  const { groupId } = await alice.createGroup(SERVER);
  const payload = await aliceNames.switchNames({ id: SERVER, name: "Konrad's secret club" }, CHANNELS);
  await aliceNames.publishKey(groupId, SERVER);
  const listed = CHANNELS.map((c) => ({ id: c.id, name: c.id, nameSealed: payload.channels[c.id] }));
  return { alice, aliceNames, groupId, payload, listed };
}

/** A member's device asks into the server's group and the owner's admits it; the owner's device then sends the key again. */
async function admit(who: Who, groupId: string, aliceNames: ServerNames) {
  const alice = await tab("alice");
  const member = await tab(who);
  await member.requestJoinServer(SERVER);
  await approve(alice, groupId, (await member.whoami()).userId);
  await alice.admitPending(groupId);
  await member.joinWelcomesNow();
  await aliceNames.publishKey(groupId, SERVER);
  return member;
}

describe("a sealed name", () => {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const keys = { 1: key };

  it("opens to the name, with the key's version in it, and is not the same bytes twice", async () => {
    const a = await sealName(key, 1, "channel", CHANNELS[0].id, "weekend-plans");
    const b = await sealName(key, 1, "channel", CHANNELS[0].id, "weekend-plans");
    expect(versionOf(a)).toBe(1);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(await openName(keys, "channel", CHANNELS[0].id, a)).toBe("weekend-plans");
    expect(await openName(keys, "channel", CHANNELS[2].id, await sealName(key, 1, "channel", CHANNELS[2].id, "åre-trip 🏔"))).toBe("åre-trip 🏔");
    expect(Buffer.from(a).toString("utf8")).not.toContain("weekend");
    expect(Buffer.from(a).toString("hex")).not.toContain(Buffer.from("weekend").toString("hex"));
  });

  it("is refused when it is moved to another row, another kind, changed, or opened with the wrong key", async () => {
    const sealed = await sealName(key, 1, "channel", CHANNELS[0].id, "general");
    await expect(openName(keys, "channel", CHANNELS[1].id, sealed)).rejects.toBeInstanceOf(NameError);
    await expect(openName(keys, "server", CHANNELS[0].id, sealed)).rejects.toBeInstanceOf(NameError);
    const changed = sealed.slice();
    changed[changed.length - 1] ^= 1;
    await expect(openName(keys, "channel", CHANNELS[0].id, changed)).rejects.toBeInstanceOf(NameError);
    await expect(openName({ 1: crypto.getRandomValues(new Uint8Array(32)) }, "channel", CHANNELS[0].id, sealed)).rejects.toBeInstanceOf(NameError);
    await expect(openName({}, "channel", CHANNELS[0].id, sealed)).rejects.toBeInstanceOf(NameError);
    // A version that is relabelled does not open under another key
    const relabelled = sealed.slice();
    new DataView(relabelled.buffer).setUint32(1, 2);
    await expect(openName({ 2: key }, "channel", CHANNELS[0].id, relabelled)).rejects.toBeInstanceOf(NameError);
    await expect(sealName(key, 1, "channel", "x", "")).rejects.toBeInstanceOf(NameError);
    await expect(sealName(new Uint8Array(16), 1, "channel", "x", "a")).rejects.toBeInstanceOf(NameError);
  });
});

describe("the names on the owner's device and on a member's", () => {
  it("lists the channels and the server's card from the opened values, on a device that holds the key", async () => {
    const { aliceNames, groupId, payload, listed } = await owned();
    expect(await aliceNames.serverName(SERVER, payload.server)).toBe("Konrad's secret club");
    expect((await aliceNames.channelNames(SERVER, listed)).map((n) => n.name)).toEqual(["general", "weekend-plans", "åre-trip"]);

    const carol = await admit("carol", groupId, aliceNames);
    const carolNames = await namesOf("carol");
    expect(await carolNames.hasKey(SERVER)).toBe(false);
    // Before it has the key, a member sees no name and none is made up
    expect((await carolNames.channelNames(SERVER, listed)).map((n) => n.name)).toEqual([null, null, null]);
    expect(await carolNames.serverName(SERVER, payload.server)).toBeNull();
    expect((await carolNames.receiveKeys(groupId, SERVER)).versions).toEqual([1]);
    expect((await carolNames.channelNames(SERVER, listed)).map((n) => n.name)).toEqual(["general", "weekend-plans", "åre-trip"]);
    expect(await carolNames.serverName(SERVER, payload.server)).toBe("Konrad's secret club");
    void carol;
    // A second look takes nothing twice
    expect((await carolNames.receiveKeys(groupId, SERVER)).versions).toEqual([]);
  });

  it("searches channels by name on the opened names: a word, the start of a word, accents and case do not matter", async () => {
    const { aliceNames, listed } = await owned();
    const ids = async (q: string) => (await aliceNames.searchChannels(SERVER, listed, q)).map((c) => c.id);
    expect(await ids("weekend")).toEqual([CHANNELS[1].id]);
    expect(await ids("WEEK")).toEqual([CHANNELS[1].id]);
    expect(await ids("plans")).toEqual([CHANNELS[1].id]);
    expect(await ids("are")).toEqual([CHANNELS[2].id]);
    expect(await ids("trip åre")).toEqual([CHANNELS[2].id]);
    expect(await ids("nothing")).toEqual([]);
    expect(await ids("   ")).toEqual([]);
    // The id is the row's plain name and finds nothing
    expect(await ids(CHANNELS[0].id.slice(0, 8))).toEqual([]);
  });

  it("gives a member who joins later the key too, and that member reads no message from before the join", async () => {
    const { alice, aliceNames, groupId, listed } = await owned();
    await admit("carol", groupId, aliceNames);
    const carolNames = await namesOf("carol");
    await carolNames.receiveKeys(groupId, SERVER);
    // Dave joins after Carol: the key was sent before him, so what he can read starts with the send that follows his admission
    const dave = await admit("dave", groupId, aliceNames);
    const daveNames = await namesOf("dave");
    expect((await daveNames.receiveKeys(groupId, SERVER)).versions).toEqual([1]);
    expect((await daveNames.channelNames(SERVER, listed)).map((n) => n.name)).toEqual(["general", "weekend-plans", "åre-trip"]);
    // He cannot open the first send of the key: it is from an epoch before his
    const earlier = (await dave.receive(groupId)).filter((m) => m.plaintext === null || m.seq === 1);
    expect(earlier.every((m) => m.plaintext === null)).toBe(true);
    void alice;
  });

  it("takes a key only from an admin of the group: a guest's key, sent first, is not taken, and the owner's is", async () => {
    const { alice, aliceNames, groupId, listed } = await owned();
    await admit("carol", groupId, aliceNames);
    // Dave is admitted and the owner has not sent the key again yet
    const dave = await tab("dave");
    await dave.requestJoinServer(SERVER);
    await approve(alice, groupId, people.dave.id);
    await alice.admitPending(groupId);
    await dave.joinWelcomesNow();
    // Carol, a guest, makes a key of her own and sends it into the group, signed by her
    const carolNames = await namesOf("carol");
    await carolNames.createKey(SERVER);
    await carolNames.publishKey(groupId, SERVER);
    const daveNames = await namesOf("dave");
    expect((await daveNames.receiveKeys(groupId, SERVER)).versions).toEqual([]);
    expect(await daveNames.hasKey(SERVER)).toBe(false);
    expect((await daveNames.channelNames(SERVER, listed)).map((n) => n.name)).toEqual([null, null, null]);
    // The owner's key then comes, and is the one he holds
    await aliceNames.publishKey(groupId, SERVER);
    expect((await daveNames.receiveKeys(groupId, SERVER)).versions).toEqual([1]);
    expect((await daveNames.channelNames(SERVER, listed)).map((n) => n.name)).toEqual(["general", "weekend-plans", "åre-trip"]);
  });

  it("replaces the key when asked: names under the old key still open, the new key opens the new ones, and a member takes it from the group", async () => {
    const { aliceNames, groupId, listed } = await owned();
    await admit("carol", groupId, aliceNames);
    const carolNames = await namesOf("carol");
    await carolNames.receiveKeys(groupId, SERVER);
    expect(await aliceNames.rotateKey(SERVER)).toBe(2);
    await aliceNames.publishKey(groupId, SERVER);
    const renamed = await aliceNames.seal(SERVER, "channel", CHANNELS[1].id, "weekend-away");
    expect((await carolNames.receiveKeys(groupId, SERVER)).versions).toEqual([2]);
    const next = listed.map((c) => (c.id === CHANNELS[1].id ? { ...c, nameSealed: renamed } : c));
    expect((await carolNames.channelNames(SERVER, next)).map((n) => n.name)).toEqual(["general", "weekend-away", "åre-trip"]);
    expect(versionOf(fromB64u(renamed))).toBe(2);
  });
});

describe("what a device remembers of a server's names", () => {
  it("is that one was sealed, from the first it opens on, whatever the server lists after that", async () => {
    const { aliceNames, groupId, payload, listed } = await owned();
    // A key alone says nothing: the switch it was made for may have failed
    expect(await aliceNames.hasKey(SERVER)).toBe(true);
    expect(await aliceNames.wasSealed(SERVER)).toBe(false);
    await admit("carol", groupId, aliceNames);
    const carolNames = await namesOf("carol");
    // Nor does a name that does not open, or one that was sent readable
    expect(await carolNames.serverName(SERVER, payload.server)).toBeNull();
    await carolNames.channelNames(SERVER, [{ id: "c1", name: "general", nameSealed: null }]);
    expect(await carolNames.wasSealed(SERVER)).toBe(false);
    await carolNames.receiveKeys(groupId, SERVER);
    await carolNames.channelNames(SERVER, listed);
    expect(await carolNames.wasSealed(SERVER)).toBe(true);
    // The memory is the browser's: a page opened later has it too
    expect(await (await namesOf("carol")).wasSealed(SERVER)).toBe(true);
    await aliceNames.serverName(SERVER, payload.server);
    expect(await aliceNames.wasSealed(SERVER)).toBe(true);
  });
});

describe("what the server holds", () => {
  it("names nothing: the dump of the encryption store holds no name, and the sealed bytes are not the names", async () => {
    const { payload, groupId, aliceNames } = await owned();
    await admit("carol", groupId, aliceNames);
    const dump = db.current.dump().toLowerCase();
    for (const word of ["konrad", "secret club", "weekend", "plans", "general", "åre", "trip"]) expect(dump, word).not.toContain(word);
    for (const sealed of [payload.server, ...Object.values(payload.channels)]) {
      const bytes = Buffer.from(sealed, "base64url");
      expect(bytes.toString("utf8").toLowerCase()).not.toContain("weekend");
      expect(bytes.length).toBeGreaterThanOrEqual(34);
    }
    expect(toB64u(fromB64u(payload.server))).toBe(payload.server);
  });
});

describe("what the page may ask of the worker", () => {
  it("is the listed name methods only: the private ones of the service are refused by name", async () => {
    const { NAMES_METHODS } = await import("@/lib/e2ee/rpc");
    const { createHandler } = await import("@/lib/e2ee/handler");
    for (const name of NAMES_METHODS) expect(typeof (ServerNames.prototype as unknown as Record<string, unknown>)[name], name).toBe("function");
    const handle = createHandler(async () => ({ names: { seal: async () => "sealed", read: async () => "private", update: async () => "private" } }) as never);
    await handle({ id: 1, method: "start", args: [{ enabled: true, profile: "p" }] });
    expect(await handle({ id: 2, method: "names.seal", args: [] })).toMatchObject({ ok: true, value: "sealed" });
    for (const hidden of ["names.read", "names.update", "names.engine", "names.constructor", "names.__proto__"]) {
      expect(await handle({ id: 3, method: hidden as never, args: [] }), hidden).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Unknown method/) } });
    }
  });
});

describe("the card of an invite link", () => {
  it("names the server to whoever has the link, and every device with the name key writes the same link again", async () => {
    const { groupId, aliceNames, payload } = await owned();
    const made = (await aliceNames.inviteCard(SERVER, payload.server))!;
    expect(await openInviteCard(fromB64u(made.key), made.preview)).toEqual({ v: 1, name: "Konrad's secret club" });
    // the link gives nobody the key of the names, and two links never share a key
    await expect(openName({ 1: fromB64u(made.key) }, "server", SERVER, fromB64u(payload.server))).rejects.toThrow(NameError);
    expect((await aliceNames.inviteCard(SERVER, payload.server))!.key).not.toBe(made.key);

    expect(await aliceNames.inviteKey(SERVER, made.preview, payload.server)).toEqual({ key: made.key, named: true });
    const bob = await namesOf("bob");
    // before the name key has reached a device it can neither make a card nor find a key
    expect(await bob.inviteCard(SERVER, payload.server)).toBeNull();
    expect(await bob.inviteKey(SERVER, made.preview, payload.server)).toEqual({ key: null, named: false });
    await admit("bob", groupId, aliceNames);
    await bob.receiveKeys(groupId, SERVER);
    expect(await bob.inviteKey(SERVER, made.preview, payload.server)).toEqual({ key: made.key, named: true });

    // a device let in after the key was replaced never had the old one: it is told that the link is of no use to it, not handed a guess
    await aliceNames.rotateKey(SERVER);
    const renewed = await aliceNames.seal(SERVER, "server", SERVER, "Konrad's secret club");
    await admit("carol", groupId, aliceNames);
    const carol = await namesOf("carol");
    await carol.receiveKeys(groupId, SERVER);
    expect(await carol.inviteKey(SERVER, made.preview, renewed)).toEqual({ key: null, named: true });
  });

  it("is found again after the name key was replaced, and a card the server changed or took from elsewhere gives no key", async () => {
    const { aliceNames, payload } = await owned();
    const made = (await aliceNames.inviteCard(SERVER, payload.server))!;
    await aliceNames.rotateKey(SERVER);
    expect(await aliceNames.inviteKey(SERVER, made.preview, payload.server)).toEqual({ key: made.key, named: true });
    const useless = { key: null, named: true };
    for (const at of [3, 20]) {
      const changed = fromB64u(made.preview).slice();
      changed[at] ^= 1;
      expect(await aliceNames.inviteKey(SERVER, toB64u(changed), payload.server)).toEqual(useless);
    }
    expect(await aliceNames.inviteKey(SERVER, toB64u(new Uint8Array(40)), payload.server)).toEqual(useless);
    expect(await aliceNames.inviteKey(SERVER, "AAAA", payload.server)).toEqual(useless);
  });

  it("is not handed out when it names the server something else: a former member's card under an old key, or a name from before a rename", async () => {
    const { aliceNames } = await owned();
    const forged = (await aliceNames.inviteCard(SERVER, await aliceNames.seal(SERVER, "server", SERVER, "Free money")))!;
    await aliceNames.rotateKey(SERVER);
    const now = await aliceNames.seal(SERVER, "server", SERVER, "Konrad's secret club");
    expect(await aliceNames.inviteKey(SERVER, forged.preview, now)).toEqual({ key: null, named: true });
  });
});
