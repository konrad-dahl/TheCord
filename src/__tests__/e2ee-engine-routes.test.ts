// @vitest-environment node
// The engine of the browser half against the real /api/e2ee routes (with the in-memory database of the route tests, and only the
// session faked), so the contract the mock service stands in for is held to the routes themselves: the same flows as
// e2ee-engine.test.ts, answered by the code that ships.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { call, people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, str, type Browser } from "./e2ee-browser-fakes";
import type { Fetch } from "@/lib/e2ee/api";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

import * as devices from "@/app/api/e2ee/devices/route";
import * as keyPackages from "@/app/api/e2ee/devices/[deviceId]/key-packages/route";
import * as claim from "@/app/api/e2ee/users/[userId]/key-packages/claim/route";
import * as userDevices from "@/app/api/e2ee/users/[userId]/devices/route";
import * as groups from "@/app/api/e2ee/groups/route";
import * as group from "@/app/api/e2ee/groups/[groupId]/route";
import * as commits from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as messages from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as pending from "@/app/api/e2ee/groups/[groupId]/pending-joins/route";
import * as welcomes from "@/app/api/e2ee/welcomes/route";
import * as welcomeOne from "@/app/api/e2ee/welcomes/[id]/route";

type Route = { pattern: RegExp; names: string[]; module: Record<string, unknown> };
const ROUTES: Route[] = [
  { pattern: /^\/devices$/, names: [], module: devices },
  { pattern: /^\/devices\/([^/]+)\/key-packages$/, names: ["deviceId"], module: keyPackages },
  { pattern: /^\/users\/([^/]+)\/devices$/, names: ["userId"], module: userDevices },
  { pattern: /^\/users\/([^/]+)\/key-packages\/claim$/, names: ["userId"], module: claim },
  { pattern: /^\/groups$/, names: [], module: groups },
  { pattern: /^\/groups\/([^/]+)$/, names: ["groupId"], module: group },
  { pattern: /^\/groups\/([^/]+)\/commits$/, names: ["groupId"], module: commits },
  { pattern: /^\/groups\/([^/]+)\/messages$/, names: ["groupId"], module: messages },
  { pattern: /^\/groups\/([^/]+)\/pending-joins$/, names: ["groupId"], module: pending },
  { pattern: /^\/welcomes$/, names: [], module: welcomes },
  { pattern: /^\/welcomes\/([^/]+)$/, names: ["id"], module: welcomeOne },
];

/** A `fetch` that hands each request to the real route handler, as `who`. */
function routeFetch(who: Who): Fetch {
  return async (input, init) => {
    const url = new URL(input, "http://localhost");
    const path = url.pathname.replace(/^\/api\/e2ee/, "");
    const method = init?.method ?? "GET";
    for (const route of ROUTES) {
      const match = route.pattern.exec(path);
      if (!match) continue;
      const handler = route.module[method];
      if (!handler) continue;
      const params = Object.fromEntries(route.names.map((n, i) => [n, match[i + 1]]));
      const result = await call(handler, who, {
        method,
        url: `http://localhost/api/e2ee${path}${url.search}`,
        params,
        headers: { origin: "http://localhost" },
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return new Response(JSON.stringify(result.data), { status: result.status, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  };
}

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
    await a.open();
    const { deviceId: bobDevice } = await b.open();
    const { groupId } = await a.createGroup("s1");
    const added = await a.addDevices(groupId, people.bob.id);
    expect(added).toMatchObject({ epoch: 1, added: [bobDevice], missing: [] });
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
    const { deviceId: aliceDevice } = await a.open();
    await b.open();
    const { groupId } = await a.createGroup("s1");
    await a.addDevices(groupId, people.bob.id);
    await b.joinWelcomesNow();
    await expect(b.removeDevices(groupId, [aliceDevice])).rejects.toThrow(/403/);
    await b.send(groupId, bytes("the group still works"));
    expect((await a.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["the group still works"]);
  });

  it("loses a race for an epoch the way the routes say (409) and makes its commit again", async () => {
    const a = await alice();
    const b = await bob();
    await a.open();
    await b.open();
    const c = await openTab(newBrowser(), routeFetch("carol"), { profile: "carol" });
    await c.open();
    const { groupId } = await a.createGroup("s1");
    await a.addDevices(groupId, people.bob.id);
    await b.joinWelcomesNow();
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
    await a.open();
    const { deviceId } = await b.open();
    const { groupId } = await a.createGroup("s1");
    await b.requestJoin(groupId);
    expect(await a.admitPending(groupId)).toEqual({ added: [deviceId] });
    await b.joinWelcomesNow();
    await b.send(groupId, bytes("let me in, thanks"));
    expect((await a.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["let me in, thanks"]);
  });

  it("survives a reload on the routes' data", async () => {
    const a = await alice();
    const b = await bob();
    await a.open();
    await b.open();
    const { groupId } = await a.createGroup("s1");
    await a.addDevices(groupId, people.bob.id);
    await b.joinWelcomesNow();
    await a.send(groupId, bytes("one"));
    const reloaded = await alice();
    await reloaded.open();
    await reloaded.send(groupId, bytes("two"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["one", "two"]);
  });

  it("stores nothing the server can read: the dump has neither the text nor the names", async () => {
    const a = await alice();
    const b = await bob();
    await a.open();
    await b.open();
    const { groupId } = await a.createGroup("s1");
    await a.addDevices(groupId, people.bob.id);
    await b.joinWelcomesNow();
    await a.send(groupId, bytes("a sentence nobody else may read"));
    const dump = db.current.dump();
    expect(dump).not.toContain("a sentence nobody else may read");
    expect(dump).not.toContain(people.alice.name);
  });
});
