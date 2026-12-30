// @vitest-environment node
// A group the server made and no device ever stored (the tab closed in between), on the real engine and the real /api/e2ee
// routes: the account that made it finishes it or replaces it at the next open, nobody else can, and a group that a device
// holds, or that anything was committed or sent in, stays as it is.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { bytes, newBrowser, openTab, provision, str, type Browser, letIn } from "./e2ee-browser-fakes";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

import { routeFetch } from "./e2ee-route-fetch";
import type { Fetch } from "@/lib/e2ee/api";

const SERVER = "s1";
const id = (who: Who) => people[who].id;

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push(
    { id: "m1", userId: id("alice"), serverId: SERVER, role: "OWNER" },
    { id: "m2", userId: id("bob"), serverId: SERVER, role: "MODERATOR" },
    { id: "m3", userId: id("carol"), serverId: SERVER, role: "GUEST" },
  );
});
afterEach(() => vi.unstubAllEnvs());

/** The tab closes: the request reaches the server, and the page never hears the answer (or, with `before`, never sends it). */
function closingOn(who: Who, method: string, path: RegExp, before = false): Fetch {
  const real = routeFetch(who);
  return async (input, init) => {
    const hit = (init?.method ?? "GET") === method && path.test(new URL(input, "http://localhost").pathname);
    if (hit && before) throw new TypeError("the tab closed");
    const response = await real(input, init);
    if (hit) throw new TypeError("the tab closed");
    return response;
  };
}
const MAKE_GROUP = /\/api\/e2ee\/groups$/;
const CURSOR = /\/cursor$/;

const tab = (browser: Browser, who: Who, fetchFn: Fetch = routeFetch(who)) => openTab(browser, fetchFn, { profile: who });

/** A person with one certified device. */
async function person(who: Who) {
  const browser = newBrowser();
  const engine = await tab(browser, who);
  const { deviceId, recoveryKey } = await provision(engine);
  return { browser, engine, deviceId, recoveryKey: recoveryKey! };
}

/** Another device of a person who has one already. */
async function otherDevice(who: Who, recoveryKey: string) {
  const browser = newBrowser();
  const engine = await tab(browser, who);
  await engine.open();
  const { deviceId } = await engine.restoreWithRecoveryKey(recoveryKey);
  return { browser, engine, deviceId };
}

const groupRows = () => db.current.tables.e2eeGroup.rows;
const rosterOf = (groupId: string) => db.current.tables.e2eeGroupMember.rows.filter((m) => m.groupId === groupId).map((m) => m.deviceId);

/** The device's page is gone after the server made the group and before the device stored it. */
async function abandon(browser: Browser, who: Who) {
  const closing = await tab(browser, who, closingOn(who, "POST", MAKE_GROUP));
  await expect(closing.channels.open(SERVER)).rejects.toThrow("the tab closed");
  expect(groupRows()).toHaveLength(1);
  return groupRows()[0].id as string;
}

/** A group as the code before the chosen ids left it: on the server, with the device in it, and nothing on the device. */
async function orphanOfOlderCode(who: Who, deviceId: string) {
  const response = await routeFetch(who)("/api/e2ee/groups", { method: "POST", body: JSON.stringify({ deviceId, serverId: SERVER }) });
  expect(response.status).toBe(201);
  return ((await response.json()) as { groupId: string }).groupId;
}

/** The group works: the owner adds Bob and he reads what she says. */
async function talk(alice: Awaited<ReturnType<typeof person>>["engine"], groupId: string) {
  const bob = await person("bob");
  await letIn(alice, groupId, id("bob"));
  await bob.engine.joinWelcomesNow();
  await alice.send(groupId, bytes("it works"));
  expect((await bob.engine.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["it works"]);
}

describe("a group whose device never stored it", () => {
  it("is finished by the same device at the next open, with the same id", async () => {
    const alice = await person("alice");
    const abandoned = await abandon(alice.browser, "alice");

    const again = await tab(alice.browser, "alice");
    expect(await again.channels.open(SERVER)).toMatchObject({ groupId: abandoned, joined: true, made: true });
    expect(groupRows().map((g) => g.id)).toEqual([abandoned]);
    await talk(again, abandoned);
  });

  it("is made at the next open when the tab closed before the server was reached, under the id already written down", async () => {
    const alice = await person("alice");
    const closing = await tab(alice.browser, "alice", closingOn("alice", "POST", MAKE_GROUP, true));
    await expect(closing.channels.open(SERVER)).rejects.toThrow("the tab closed");
    expect(groupRows()).toHaveLength(0);

    const again = await tab(alice.browser, "alice");
    const { groupId, joined } = await again.channels.open(SERVER);
    expect(joined).toBe(true);
    expect(groupRows().map((g) => g.id)).toEqual([groupId]);
  });

  it("is replaced by another device of the account that made it, and the first device joins the new one", async () => {
    const alice = await person("alice");
    const phone = await otherDevice("alice", alice.recoveryKey);
    const abandoned = await abandon(alice.browser, "alice");

    const opened = await phone.engine.channels.open(SERVER);
    expect(opened).toMatchObject({ joined: true, made: true });
    expect(opened.groupId).not.toBe(abandoned);
    expect(groupRows().map((g) => g.id)).toEqual([opened.groupId]);
    // opening added the person's first device, which takes its welcome and writes nothing over the new group
    const first = await tab(alice.browser, "alice");
    expect(await first.channels.open(SERVER)).toMatchObject({ groupId: opened.groupId, joined: true, made: false });
    expect(rosterOf(opened.groupId).sort()).toEqual([alice.deviceId, phone.deviceId].sort());
  });

  it("is replaced by the same device when it was left by the code before this one", async () => {
    const alice = await person("alice");
    const orphan = await orphanOfOlderCode("alice", alice.deviceId);

    const opened = await alice.engine.channels.open(SERVER);
    expect(opened).toMatchObject({ joined: true, made: true });
    expect(opened.groupId).not.toBe(orphan);
    expect(groupRows().map((g) => g.id)).toEqual([opened.groupId]);
    await talk(alice.engine, opened.groupId!);
  });

  it("is replaced after the device that made it was removed", async () => {
    const alice = await person("alice");
    const phone = await otherDevice("alice", alice.recoveryKey);
    const abandoned = await abandon(alice.browser, "alice");
    await phone.engine.revokeDevice(alice.deviceId);
    expect(rosterOf(abandoned)).toEqual([]);

    const opened = await phone.engine.channels.open(SERVER);
    expect(opened).toMatchObject({ joined: true, made: true });
    expect(groupRows().map((g) => g.id)).toEqual([opened.groupId]);
  });

  it("is finished for a private channel by asking for that channel's group again", async () => {
    db.current.tables.channel.rows.push({ id: "c1", serverId: SERVER, name: "c1", isPrivate: true });
    db.current.tables.channelMember.rows.push({ channelId: "c1", memberId: "m1" });
    const alice = await person("alice");
    const closing = await tab(alice.browser, "alice", closingOn("alice", "POST", MAKE_GROUP));
    await expect(closing.createGroup(SERVER, "c1")).rejects.toThrow("the tab closed");
    const abandoned = groupRows()[0].id;

    const again = await tab(alice.browser, "alice");
    expect(await again.createGroup(SERVER, "c1")).toEqual({ groupId: abandoned, epoch: 0 });
    expect(groupRows()).toHaveLength(1);
  });

  it("is left alone by everyone else, an admin included", async () => {
    const alice = await person("alice");
    const abandoned = await abandon(alice.browser, "alice");
    const bob = await person("bob");

    expect(await bob.engine.channels.open(SERVER)).toMatchObject({ groupId: abandoned, joined: false, made: false });
    const listed = await routeFetch("bob")(`/api/e2ee/servers/${SERVER}/groups`);
    expect(JSON.stringify(await listed.json())).not.toContain("unfinished");
    for (const extra of [{ replaces: abandoned, groupId: crypto.randomUUID() }, { groupId: abandoned }]) {
      const response = await routeFetch("bob")("/api/e2ee/groups", { method: "POST", body: JSON.stringify({ deviceId: bob.deviceId, serverId: SERVER, ...extra }) });
      expect(response.status).toBe(409);
    }
    expect(groupRows().map((g) => g.id)).toEqual([abandoned]);
    expect(rosterOf(abandoned)).toEqual([alice.deviceId]);
  });
});

describe("a group that a device holds", () => {
  it("is not replaced by another device of its owner, although nothing has happened in it", async () => {
    const alice = await person("alice");
    const phone = await otherDevice("alice", alice.recoveryKey);
    // the owner's first device makes the group while it is the only one in it
    const { groupId } = await alice.engine.createGroup(SERVER);

    expect(await phone.engine.channels.open(SERVER)).toMatchObject({ groupId, joined: false, made: false });
    expect(groupRows().map((g) => g.id)).toEqual([groupId]);
    expect(rosterOf(groupId)).toEqual([alice.deviceId]);
  });

  it("is kept when the tab closed before the server heard that it was stored", async () => {
    const alice = await person("alice");
    const closing = await tab(alice.browser, "alice", closingOn("alice", "PUT", CURSOR, true));
    const { groupId } = await closing.createGroup(SERVER);

    const again = await tab(alice.browser, "alice");
    expect(await again.channels.open(SERVER)).toMatchObject({ groupId, joined: true, made: false });
    expect(groupRows().map((g) => g.id)).toEqual([groupId]);
    // and now the server has heard it, so another device leaves it alone
    const phone = await otherDevice("alice", alice.recoveryKey);
    expect(await phone.engine.channels.open(SERVER)).toMatchObject({ groupId, made: false });
  });

  it("is followed by a device whose word that it stored the old one never arrived", async () => {
    const alice = await person("alice");
    const deaf = await tab(alice.browser, "alice", closingOn("alice", "PUT", CURSOR, true));
    const { groupId: old } = await deaf.channels.open(SERVER);
    // set up afterwards, so the first device has not added it and nothing was committed in the group
    const phone = await otherDevice("alice", alice.recoveryKey);
    const { groupId } = await phone.engine.channels.open(SERVER);
    expect(groupId).not.toBe(old);

    const again = await tab(alice.browser, "alice");
    expect(await again.channels.open(SERVER)).toMatchObject({ groupId, joined: true });
    await phone.engine.channels.send(SERVER, "general", { text: "after the change of group" });
    await again.channels.receive(SERVER);
    expect((await again.channels.messages(SERVER, "general")).map((m) => m.text)).toEqual(["after the change of group"]);
  });

  it("is not replaced when an older version made it", async () => {
    const alice = await person("alice");
    const phone = await otherDevice("alice", alice.recoveryKey);
    const standing = await orphanOfOlderCode("alice", alice.deviceId);

    expect(await phone.engine.channels.open(SERVER)).toMatchObject({ groupId: standing, joined: false, made: false });
    expect(groupRows().map((g) => g.id)).toEqual([standing]);
  });

  it("is refused a second time to the device that holds it, as before", async () => {
    const alice = await person("alice");
    const { groupId } = await alice.engine.createGroup(SERVER);
    await expect(alice.engine.createGroup(SERVER)).rejects.toMatchObject({ status: 409, body: { groupId } });
    expect(groupRows().map((g) => g.id)).toEqual([groupId]);
  });

  it("is never replaced once something was committed or sent in it, whoever asks", async () => {
    const alice = await person("alice");
    const orphan = await orphanOfOlderCode("alice", alice.deviceId);
    for (const state of [{ epoch: BigInt(1) }, { nextSeq: BigInt(1) }]) {
      Object.assign(groupRows()[0], { epoch: BigInt(0), nextSeq: BigInt(0), unstoredById: id("alice") }, state);
      const response = await routeFetch("alice")("/api/e2ee/groups", { method: "POST", body: JSON.stringify({ deviceId: alice.deviceId, serverId: SERVER, groupId: crypto.randomUUID(), replaces: orphan }) });
      expect(response.status).toBe(409);
    }
    expect(groupRows().map((g) => g.id)).toEqual([orphan]);
  });
});
