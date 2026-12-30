// @vitest-environment node
// The engine of the browser half against the real /api/e2ee routes (with the in-memory database of the route tests, and only the
// session faked), so the contract the mock service stands in for is held to the routes themselves: the same flows as
// e2ee-engine.test.ts, answered by the code that ships.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser, approve, letIn, saysWhose } from "./e2ee-browser-fakes";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

import { routeFetch } from "./e2ee-route-fetch";

let aliceBrowser: Browser;
let bobBrowser: Browser;

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push(
    { id: "m1", userId: people.alice.id, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: "s1", role: "GUEST" },
    { id: "m3", userId: people.carol.id, serverId: "s1", role: "GUEST" },
  );
  aliceBrowser = newBrowser();
  bobBrowser = newBrowser();
});
afterEach(() => vi.unstubAllEnvs());

const alice = () => openTab(aliceBrowser, routeFetch("alice"), { profile: "alice" });
const bob = () => openTab(bobBrowser, routeFetch("bob"), { profile: "bob" });

describe("the engine on the real routes", () => {
  it("registers, adds a person, exchanges messages, commits and removes", async () => {
    const a = await alice();
    const b = await bob();
    await provision(a);
    const { deviceId: bobDevice } = await provision(b);
    const { groupId } = await a.createGroup("s1");
    const added = await letIn(a, groupId, people.bob.id);
    expect(added).toEqual({ added: [bobDevice] });
    await b.joinWelcomesNow();

    await a.send(groupId, bytes("hello Bob"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["hello Bob"]);
    await b.send(groupId, bytes("hello Alice"));
    expect((await a.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["hello Alice"]);

    await a.commit(groupId);
    await a.send(groupId, bytes("after the commit"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toContain("after the commit");

    // The owner takes Bob's device out; Bob finds out from the 404 the routes give a device that is not in the group.
    await a.removeDevices(groupId, [bobDevice]);
    await a.send(groupId, bytes("after the removal"));
    const left = await b.receive(groupId);
    expect(JSON.stringify(left.map((m) => str(m.plaintext)))).not.toContain("after the removal");
    expect((await b.groups())[0].removed).toBe(true);
  });

  it("holds the routes' rule that only an owner or a moderator removes someone else's device", async () => {
    const a = await alice();
    const b = await bob();
    const { deviceId: aliceDevice } = await provision(a);
    await provision(b);
    const { groupId } = await a.createGroup("s1");
    await letIn(a, groupId, people.bob.id);
    await b.joinWelcomesNow();
    await expect(b.removeDevices(groupId, [aliceDevice])).rejects.toThrow(/403/);
    await b.send(groupId, bytes("the group still works"));
    expect((await a.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["the group still works"]);
  });

  it("asks for commits only when the group's epoch has moved", async () => {
    const asked: string[] = [];
    const a = await alice();
    const b = await openTab(bobBrowser, (input, init) => {
      asked.push(input);
      return routeFetch("bob")(input, init);
    }, { profile: "bob" });
    await provision(a);
    await provision(b);
    const { groupId } = await a.createGroup("s1");
    await letIn(a, groupId, people.bob.id);
    await b.joinWelcomesNow();
    const commitsAsked = async () => {
      asked.length = 0;
      await b.receive(groupId);
      return asked.filter((url) => url.includes("/commits")).length;
    };
    await a.send(groupId, bytes("same epoch"));
    expect(await commitsAsked()).toBe(0);
    await a.commit(groupId);
    // A commit with no message after it is still taken in
    expect(await commitsAsked()).toBe(1);
    expect((await b.groups())[0].epoch).toBe(2);
    expect(await commitsAsked()).toBe(0);
  });

  it("catches up over commits that come one page at a time", async () => {
    const a = await alice();
    const b = await openTab(bobBrowser, routeFetch("bob", (path, method, response) => {
      // The smallest page a server may answer: one commit, and word that there are more
      const data = response.data as { commits?: unknown[] };
      if (method !== "GET" || !path.endsWith("/commits") || (data.commits?.length ?? 0) < 2) return;
      return { status: response.status, data: { ...data, commits: data.commits!.slice(0, 1), hasMore: true } };
    }), { profile: "bob" });
    await provision(a);
    await provision(b);
    const { groupId } = await a.createGroup("s1");
    await letIn(a, groupId, people.bob.id);
    await b.joinWelcomesNow();
    for (let i = 0; i < 3; i++) await a.commit(groupId);
    await a.send(groupId, bytes("three epochs on"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["three epochs on"]);
    expect((await b.groups())[0].epoch).toBe(4);
  });

  it("loses a race for an epoch the way the routes say (409) and makes its commit again", async () => {
    const a = await alice();
    const b = await bob();
    await provision(a);
    await provision(b);
    const c = await openTab(newBrowser(), routeFetch("carol"), { profile: "carol" });
    await provision(c);
    // Adding someone else is for the admins of the server: both who race here are
    db.current.tables.member.rows.find((m) => m.userId === people.bob.id)!.role = "MODERATOR";
    const { groupId } = await a.createGroup("s1");
    await letIn(a, groupId, people.bob.id);
    await b.joinWelcomesNow();
    await saysWhose(a, "s1", groupId, b);
    for (const admin of [a, b]) await approve(admin, groupId, people.carol.id);
    const both = await Promise.all([a.addDevices(groupId, people.carol.id), b.addDevices(groupId, people.carol.id)]);
    expect(both.map((r) => r.added.length).sort()).toEqual([0, 1]);
    await c.joinWelcomesNow();
    await c.send(groupId, bytes("hi both"));
    expect((await a.receive(groupId)).map((m) => str(m.plaintext))).toContain("hi both");
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toContain("hi both");
  });

  it("joins by asking: a pending join is admitted by a member with one commit", async () => {
    const a = await alice();
    const b = await bob();
    await provision(a);
    const { deviceId } = await provision(b);
    const { groupId } = await a.createGroup("s1");
    await b.requestJoin(groupId);
    await approve(a, groupId, people.bob.id);
    expect(await a.admitPending(groupId)).toEqual({ added: [deviceId] });
    await b.joinWelcomesNow();
    await b.send(groupId, bytes("let me in, thanks"));
    expect((await a.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["let me in, thanks"]);
  });

  it("survives a reload on the routes' data", async () => {
    const a = await alice();
    const b = await bob();
    await provision(a);
    await provision(b);
    const { groupId } = await a.createGroup("s1");
    await letIn(a, groupId, people.bob.id);
    await b.joinWelcomesNow();
    await a.send(groupId, bytes("one"));
    const reloaded = await alice();
    await provision(reloaded);
    await reloaded.send(groupId, bytes("two"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["one", "two"]);
  });

  it("stores nothing the server can read: the dump has neither the text nor the names", async () => {
    const a = await alice();
    const b = await bob();
    await provision(a);
    await provision(b);
    const { groupId } = await a.createGroup("s1");
    await letIn(a, groupId, people.bob.id);
    await b.joinWelcomesNow();
    await a.send(groupId, bytes("a sentence nobody else may read"));
    const dump = db.current.dump();
    expect(dump).not.toContain("a sentence nobody else may read");
    expect(dump).not.toContain(people.alice.name);
  });
});
