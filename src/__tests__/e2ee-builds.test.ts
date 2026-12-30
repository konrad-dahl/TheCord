// @vitest-environment node
// The members' clients compare the build they run, inside the encrypted group (src/lib/e2ee/builds.ts), on the real wasm engine and the
// real /api/e2ee routes over the in-memory database: each client puts its pinned manifest's sequence and hash, and the hash of the key
// that signed it, into a signed application message of the server's group; a client that reads a member's report that is on another key,
// or on an unknown or a lower build, has a warning for that member; a report no one signed, one replayed and one that is not a
// build's are believed no further than the signature allows; and the database holds nothing of any of it in the clear.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser, openApproved } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { E2eeApi } from "@/lib/e2ee/api";
import { compareBuild, type BuildPin } from "@/lib/e2ee/builds";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { Vault } from "@/lib/e2ee/vault";
import { decodeBody, encodeBody, parseBody, ProtocolError, sealEnvelope } from "@/lib/e2ee/dm-protocol";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const S = "s1";
const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;

/** A sha384-style hash the service worker would write, made from one letter. */
const hashOf = (letter: string) => "sha384-" + Buffer.alloc(48, letter.charCodeAt(0)).toString("base64");
const OWNER_KEY = hashOf("k");
const OTHER_KEY = hashOf("x");
/** The build everyone honest runs: sequence 10 of the owner's key. */
const HONEST: BuildPin = { sequence: 10, hash: hashOf("m"), key: OWNER_KEY };

const browsers: Partial<Record<Who, Browser>> = {};

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  for (const key of Object.keys(browsers)) delete browsers[key as Who];
  db.current.tables.member.rows.push({ id: "m1", userId: A, serverId: S, role: "OWNER" }, { id: "m2", userId: B, serverId: S, role: "GUEST" }, { id: "m3", userId: C, serverId: S, role: "GUEST" });
});
afterEach(() => vi.unstubAllEnvs());

async function device(who: Who): Promise<E2eeEngine> {
  const browser = (browsers[who] ??= newBrowser());
  return Engine.create({ enabled: true, profile: who, Mls: await loadModule(), store: browser.store, vault: new Vault(browser.keys), locks: browser.locks, api: new E2eeApi(routeFetch(who)) });
}

/** Alice, Bob and Carol have a device each and are in the server's group. */
async function world() {
  const a = await device("alice");
  const b = await device("bob");
  const c = await device("carol");
  for (const d of [a, b, c]) await provision(d);
  const { groupId } = await openApproved(a, S, [A, B, C]);
  await b.channels.open(S);
  await c.channels.open(S);
  return { a, b, c, groupId: groupId! };
}

/** What a device holds after it read the group, compared with the build it runs. */
async function seenBy(engine: E2eeEngine, mine: BuildPin | null) {
  await engine.channels.receive(S);
  return engine.builds.warnings(S, mine);
}

describe("a build report", () => {
  const body = { k: "build", seq: 10, hash: hashOf("m"), key: OWNER_KEY, ts: 1_700_000_000_000 };

  it("is the sequence, the manifest's hash and the signing key's hash, and nothing else survives the parse", () => {
    expect(parseBody({ ...body, extra: "x", admin: true })).toEqual(body);
    expect(decodeBody(encodeBody(parseBody(body)))).toEqual(body);
  });

  it("refuses a hash that is not a sha384, a sequence out of range and a time that is not one", () => {
    for (const bad of [{ hash: "sha256-abc" }, { hash: "sha384-short" }, { hash: 5 }, { key: "" }, { key: undefined }, { seq: -1 }, { seq: 1.5 }, { seq: "10" }, { seq: 2 ** 43 }, { ts: -1 }, { ts: "now" }]) {
      expect(() => parseBody({ ...body, ...bad })).toThrow(ProtocolError);
    }
  });
});

describe("how a member's build stands against this client's own", () => {
  it("is nothing for the same build, and for a newer one under the same key (that is this client's own update to take)", () => {
    expect(compareBuild(HONEST, HONEST)).toBeNull();
    expect(compareBuild(HONEST, { ...HONEST, sequence: 11, hash: hashOf("n") })).toBeNull();
  });

  it("is `key` for a build signed by another key, whatever its sequence", () => {
    for (const sequence of [3, 10, 11]) expect(compareBuild(HONEST, { ...HONEST, sequence, key: OTHER_KEY })).toBe("key");
  });

  it("is `unknown` for the same sequence with another manifest, and `behind` for a lower sequence under the same key", () => {
    expect(compareBuild(HONEST, { ...HONEST, hash: hashOf("z") })).toBe("unknown");
    expect(compareBuild(HONEST, { ...HONEST, sequence: 9, hash: hashOf("l") })).toBe("behind");
  });
});

describe("the members' clients checking each other in the group", () => {
  it("raises nothing while every client runs the same build, and nothing for a client that has said nothing", async () => {
    const { a, b, c } = await world();
    await a.builds.publish((await a.groups())[0].groupId, HONEST);
    await b.builds.publish((await b.groups())[0].groupId, HONEST);
    expect(await seenBy(a, HONEST)).toEqual([]);
    expect(await seenBy(b, HONEST)).toEqual([]);
    // Carol sent no report: an older client, or one with no pin
    expect(await seenBy(c, HONEST)).toEqual([]);
  });

  it("warns the honest client of the one that reports a build signed by another key, naming that member only", async () => {
    const { a, b, c, groupId } = await world();
    await a.builds.publish(groupId, HONEST);
    await b.builds.publish(groupId, HONEST);
    const rigged: BuildPin = { sequence: 10, hash: hashOf("e"), key: OTHER_KEY };
    await c.builds.publish(groupId, rigged);
    for (const honest of [a, b]) {
      expect(await seenBy(honest, HONEST)).toEqual([{ userId: C, kind: "key", theirs: rigged }]);
    }
    // The rigged client compares itself with the others as well, and has its own warnings about them
    expect((await seenBy(c, rigged)).map((w) => [w.userId, w.kind]).sort()).toEqual([[A, "key"], [B, "key"]]);
  });

  it("warns of an unknown build (the same sequence, another manifest) and of a lower one", async () => {
    const { a, b, c, groupId } = await world();
    await b.builds.publish(groupId, { ...HONEST, hash: hashOf("e") });
    await c.builds.publish(groupId, { sequence: 7, hash: hashOf("o"), key: OWNER_KEY });
    expect((await seenBy(a, HONEST)).map((w) => [w.userId, w.kind]).sort()).toEqual([[B, "unknown"], [C, "behind"]]);
  });

  it("clears a warning when the member's client reports a matching build later, and keeps only the newest report of a person", async () => {
    const { a, b, groupId } = await world();
    await b.builds.publish(groupId, { ...HONEST, key: OTHER_KEY });
    expect((await seenBy(a, HONEST)).map((w) => w.kind)).toEqual(["key"]);
    await new Promise((r) => setTimeout(r, 5));
    await b.builds.publish(groupId, HONEST);
    expect(await seenBy(a, HONEST)).toEqual([]);
  });

  it("compares against the build now pinned: after this client updates, an older report of a member shows as behind", async () => {
    const { a, b, groupId } = await world();
    await b.builds.publish(groupId, HONEST);
    expect(await seenBy(a, HONEST)).toEqual([]);
    const updated: BuildPin = { sequence: 11, hash: hashOf("n"), key: OWNER_KEY };
    expect((await a.builds.warnings(S, updated)).map((w) => [w.userId, w.kind])).toEqual([[B, "behind"]]);
  });

  it("says nothing while this client has no pin, and never about this person's own devices", async () => {
    const { a, b, groupId } = await world();
    await b.builds.publish(groupId, { ...HONEST, key: OTHER_KEY });
    await a.builds.publish(groupId, { ...HONEST, key: OTHER_KEY });
    expect(await seenBy(a, null)).toEqual([]);
    expect((await seenBy(a, HONEST)).map((w) => w.userId)).toEqual([B]);
  });

  it("is not moved by a report replayed into the group by another member, nor by one someone else signed", async () => {
    const { a, b, c, groupId } = await world();
    const old = encodeBody({ k: "build", seq: 3, hash: hashOf("o"), key: OTHER_KEY, ts: 1_000 });
    const oldSigned = await c.attest(groupId, old);
    await c.builds.publish(groupId, HONEST);
    // Bob replays Carol's old signed report into the group: it is older than the one Carol's client sent, so it changes nothing
    await b.send(groupId, sealEnvelope(oldSigned.userId, old, oldSigned.signature));
    expect(await seenBy(a, HONEST)).toEqual([]);
    // Bob signs a report that says it is Carol's: the signature does not check against Carol's key, and it is dropped
    const forged = encodeBody({ k: "build", seq: 1, hash: hashOf("f"), key: OTHER_KEY, ts: Date.now() + 1000 });
    await b.send(groupId, sealEnvelope(C, forged, (await b.attest(groupId, forged)).signature));
    expect(await seenBy(a, HONEST)).toEqual([]);
  });

  it("is a message the server stores as ciphertext: the database holds none of the hashes, the key or the word", async () => {
    const { a, c, groupId } = await world();
    await a.builds.publish(groupId, HONEST);
    await c.builds.publish(groupId, { sequence: 10, hash: hashOf("e"), key: OTHER_KEY });
    expect(db.current.tables.e2eeMessage.rows.length).toBeGreaterThan(0);
    const dump = db.current.dump();
    for (const secret of [HONEST.hash, HONEST.key, hashOf("e"), OTHER_KEY, "sha384", '"build"']) {
      expect(dump).not.toContain(secret);
      expect(dump).not.toContain(Buffer.from(secret).toString("hex"));
    }
  });

  it("is refused at the sender when the pin is not a build's, and nothing is sent", async () => {
    const { a, groupId } = await world();
    const before = db.current.tables.e2eeMessage.rows.length;
    await expect(a.builds.publish(groupId, { sequence: 1, hash: "sha384-x", key: OWNER_KEY })).rejects.toThrow(ProtocolError);
    expect(db.current.tables.e2eeMessage.rows.length).toBe(before);
  });
});
