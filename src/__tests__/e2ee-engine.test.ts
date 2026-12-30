// @vitest-environment node
// The engine of the browser half, on the real wasm build of OpenMLS, a device's sealed state in memory and the mock service
// (the contract of /api/e2ee) as the server: two people, groups, adds, removes, commits, messages, a lost race, a reload and
// a second tab. src/__tests__/e2ee-engine-routes.test.ts runs the same flows on the real routes.
import { beforeEach, describe, expect, it } from "vitest";
import { MockE2eeService } from "@/lib/e2ee/mock-service";
import { StaleStateError } from "@/lib/e2ee/store";
import { Vault } from "@/lib/e2ee/vault";
import { asUser, bytes, newBrowser, openTab, provision, str, type Browser, approve, letIn, saysWhose } from "./e2ee-browser-fakes";

let service: MockE2eeService;
let aliceBrowser: Browser;
let bobBrowser: Browser;

beforeEach(() => {
  service = new MockE2eeService();
  service.addMember("s1", "alice", "OWNER");
  service.addMember("s1", "bob");
  service.addMember("s1", "carol");
  aliceBrowser = newBrowser();
  bobBrowser = newBrowser();
});

const alice = () => openTab(aliceBrowser, asUser(service, "alice"), { profile: "alice" });
const bob = () => openTab(bobBrowser, asUser(service, "bob"), { profile: "bob" });

async function twoInAGroup() {
  const a = await alice();
  const b = await bob();
  const { deviceId: aliceDevice } = await provision(a);
  const { deviceId: bobDevice } = await provision(b);
  const { groupId } = await a.createGroup("s1");
  await letIn(a, groupId, "bob");
  await b.joinWelcomesNow();
  return { a, b, groupId, aliceDevice, bobDevice };
}

describe("the device", () => {
  it("makes its identity once, registers it and publishes key packages", async () => {
    const a = await alice();
    const first = await provision(a);
    expect(first.deviceId).toMatch(/^[0-9a-f-]{36}$/);
    const again = await provision(await alice());
    expect(again.deviceId).toBe(first.deviceId);
    const posts = service.log.filter((l) => l.method === "POST" && l.path === "/devices");
    expect(posts).toHaveLength(1);
    const counts = await asUser(service, "alice")(`/api/e2ee/devices/${first.deviceId}/key-packages`);
    expect(await counts.json()).toEqual({ available: 30, lastResort: true });
  });

  it("keeps its state sealed: no plaintext, and a record moved to another profile does not open", async () => {
    const { a, groupId } = await twoInAGroup();
    await a.send(groupId, bytes("meet at the pier at nine"));
    const sealed = await aliceBrowser.store.read("alice");
    expect(sealed).not.toBeNull();
    const asText = Buffer.from(sealed!.data).toString("latin1");
    expect(asText).not.toContain("meet at the pier");
    expect(asText).not.toContain(groupId);
    const vault = new Vault(aliceBrowser.keys);
    await expect(vault.open("someone-else", sealed!)).rejects.toThrow();
    await expect(vault.open("alice", { ...sealed!, version: sealed!.version - 1 })).rejects.toThrow();
  });
});

describe("a group of two", () => {
  it("adds a person, and they exchange messages in both directions", async () => {
    const { a, b, groupId } = await twoInAGroup();
    expect((await b.groups())[0]).toMatchObject({ groupId, epoch: 1, removed: false });
    await a.send(groupId, bytes("hello Bob"));
    const got = await b.receive(groupId);
    expect(got.map((m) => str(m.plaintext))).toEqual(["hello Bob"]);
    await b.ack(groupId, got[0].seq);
    expect(await b.receive(groupId)).toEqual([]);
    await b.send(groupId, bytes("hello Alice"));
    expect((await a.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["hello Bob", "hello Alice"].slice(1));
  });

  it("never lets the server see a message or a name", async () => {
    const { a, groupId } = await twoInAGroup();
    await a.send(groupId, bytes("a secret sentence"));
    expect(service.dump()).not.toContain("a secret sentence");
    expect(JSON.stringify(service.log)).not.toContain("a secret sentence");
  });

  it("has both devices list each other as members", async () => {
    const { a, b, groupId, aliceDevice, bobDevice } = await twoInAGroup();
    const fromA = (await a.groups())[0].devices.sort();
    const fromB = (await b.groups())[0].devices.sort();
    expect(fromA).toEqual([aliceDevice, bobDevice].sort());
    expect(fromB).toEqual(fromA);
    expect(groupId).toBeTruthy();
  });

  it("takes a commit that renews keys and keeps the conversation going", async () => {
    const { a, b, groupId } = await twoInAGroup();
    const { epoch } = await a.commit(groupId);
    expect(epoch).toBe(2);
    await a.send(groupId, bytes("after the commit"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["after the commit"]);
    expect((await b.groups())[0].epoch).toBe(2);
  });

  it("reads a message sent in an older epoch after catching up with the commits", async () => {
    const { a, b, groupId } = await twoInAGroup();
    await a.send(groupId, bytes("one"));
    await a.commit(groupId);
    await a.send(groupId, bytes("two"));
    await a.commit(groupId);
    await a.send(groupId, bytes("three"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["one", "two", "three"]);
  });

  it("removes a device: it can read nothing sent after, and knows it is out", async () => {
    const { a, b, groupId, bobDevice } = await twoInAGroup();
    await a.send(groupId, bytes("before"));
    await b.receive(groupId);
    await a.removeDevices(groupId, [bobDevice]);
    await a.send(groupId, bytes("after the removal"));
    const got = await b.receive(groupId).catch((e: Error) => e);
    expect(got).not.toBeInstanceOf(Error);
    expect((got as { plaintext: Uint8Array }[]).map((m) => str(m.plaintext))).toContain("before");
    expect(JSON.stringify(got)).not.toContain("after the removal");
    expect((await b.groups())[0].removed).toBe(true);
    await expect(b.send(groupId, bytes("still here?"))).rejects.toThrow(/removed/);
  });

  it("does not let a guest remove someone else's device", async () => {
    const { b, groupId, aliceDevice } = await twoInAGroup();
    await expect(b.removeDevices(groupId, [aliceDevice])).rejects.toThrow(/403/);
    // The refused commit was thrown away, not left staged: the group still works.
    await b.send(groupId, bytes("still works"));
  });
});

describe("three people and a lost race", () => {
  it("lets two members commit at the same moment: one wins, the other makes its commit again", async () => {
    const { a, b, groupId } = await twoInAGroup();
    const c = await openTab(newBrowser(), asUser(service, "carol"), { profile: "carol" });
    await provision(c);
    // Alice and Bob, a moderator, each add Carol's device at once; the group takes one commit per epoch.
    service.addMember("s1", "bob", "MODERATOR");
    await saysWhose(a, "s1", groupId, b);
    for (const admin of [a, b]) await approve(admin, groupId, "carol");
    const results = await Promise.allSettled([a.addDevices(groupId, "carol"), b.addDevices(groupId, "carol")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const added = results.map((r) => (r as PromiseFulfilledResult<{ added: string[] }>).value.added.length).sort();
    expect(added).toEqual([0, 1]);
    await c.joinWelcomesNow();
    await c.send(groupId, bytes("hi both"));
    expect((await a.receive(groupId)).map((m) => str(m.plaintext))).toContain("hi both");
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toContain("hi both");
    expect((await a.groups())[0].devices).toHaveLength(3);
  });

  it("settles a commit whose answer was lost: the group had taken it", async () => {
    const { a, b, groupId } = await twoInAGroup();
    // The answer to the commit never arrives, though the group stored it.
    let lose = true;
    const fetchLosing = (input: string, init?: RequestInit) =>
      asUser(service, "alice")(input, init).then((r) => {
        if (lose && init?.method === "POST" && input.endsWith("/commits")) throw new TypeError("network down");
        return r;
      });
    const flaky = await openTab(aliceBrowser, fetchLosing, { profile: "alice" });
    await expect(flaky.commit(groupId)).rejects.toThrow(/network/);
    lose = false;
    const fresh = await openTab(aliceBrowser, asUser(service, "alice"), { profile: "alice" });
    await fresh.send(groupId, bytes("recovered"));
    expect((await fresh.groups())[0].epoch).toBe(2);
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["recovered"]);
    void a;
  });

  it("sends a message again, once, when the answer was lost", async () => {
    const { a, b, groupId } = await twoInAGroup();
    let lose = true;
    const fetchLosing = (input: string, init?: RequestInit) =>
      asUser(service, "alice")(input, init).then((r) => {
        if (lose && init?.method === "POST" && input.endsWith("/messages")) throw new TypeError("network down");
        return r;
      });
    const flaky = await openTab(aliceBrowser, fetchLosing, { profile: "alice" });
    await expect(flaky.send(groupId, bytes("only once"))).rejects.toThrow(/network/);
    lose = false;
    const fresh = await openTab(aliceBrowser, asUser(service, "alice"), { profile: "alice" });
    await fresh.receive(groupId);
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["only once"]);
    void a;
  });
});

describe("reload and a second tab", () => {
  it("survives a reload: a new page on the same database carries on", async () => {
    const { a, b, groupId, aliceDevice } = await twoInAGroup();
    await a.send(groupId, bytes("before reload"));
    // The page is gone: nothing in memory. A new one opens the same profile.
    const reloaded = await alice();
    expect((await provision(reloaded)).deviceId).toBe(aliceDevice);
    expect((await reloaded.groups())[0]).toMatchObject({ groupId, epoch: 1 });
    await reloaded.send(groupId, bytes("after reload"));
    expect((await b.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["before reload", "after reload"]);
    await b.send(groupId, bytes("reply"));
    expect((await reloaded.receive(groupId)).map((m) => str(m.plaintext))).toEqual(["reply"]);
  });

  it("lets a second tab see what the first did, and writes one at a time", async () => {
    const { a, b, groupId } = await twoInAGroup();
    const second = await alice();
    await Promise.all([a.send(groupId, bytes("from tab one")), second.send(groupId, bytes("from tab two")), a.commit(groupId), second.send(groupId, bytes("from tab two again"))]);
    expect(aliceBrowser.locks.maxExclusive).toBe(1);
    const got = (await b.receive(groupId)).map((m) => str(m.plaintext));
    expect(got.sort()).toEqual(["from tab one", "from tab two", "from tab two again"].sort());
    // Both tabs now agree on the epoch.
    expect((await a.groups())[0].epoch).toBe((await second.groups())[0].epoch);
  });

  it("refuses a writer that did not take the lock when the stored state moved", async () => {
    const { a } = await twoInAGroup();
    const sealed = (await aliceBrowser.store.read("alice"))!;
    await expect(aliceBrowser.store.write("alice", sealed.version - 1, { ...sealed, version: sealed.version })).rejects.toBeInstanceOf(StaleStateError);
    void a;
  });
});

describe("a device that is not the person's own", () => {
  it("does not take a key package the server swapped for another device's", async () => {
    const a = await alice();
    await provision(a);
    const b = await bob();
    await provision(b);
    const c = await openTab(newBrowser(), asUser(service, "carol"), { profile: "carol" });
    await provision(c);
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, "bob");
    // The server answers Bob's claim with a key package of Carol's device.
    const real = service.fetch;
    const carolDevice = (await (await asUser(service, "alice")("/api/e2ee/users/carol/devices")).json()).devices[0].deviceId as string;
    service.fetch = async (input, init) => {
      const response = await real(input, init);
      if (String(input).includes("/users/bob/key-packages/claim")) {
        const claim = await (await asUser(service, "alice")("/api/e2ee/users/carol/key-packages/claim", { method: "POST", body: "{}" })).json();
        const body = await response.json();
        body.devices[0].keyPackage = claim.devices[0].keyPackage;
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }
      return response;
    };
    const tab = await openTab(aliceBrowser, (i, init) => service.fetch(i, { ...init, headers: { ...(init?.headers as Record<string, string>), "x-mock-user": "alice" } }), { profile: "alice" });
    await expect(tab.addDevices(groupId, "bob")).rejects.toThrow(/another device/);
    expect(carolDevice).toBeTruthy();
  });
});
