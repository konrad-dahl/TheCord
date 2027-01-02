// @vitest-environment node
// Key packages whose keys have the wrong length, signed by the device they name, so every signature on them is good. The key
// agreement of suite 0x004F took a public key apart without looking at its length (RUSTSEC-2026-0331), and the module is built to
// stop at a panic: whoever added such a device had the module stop under them. They are refused with an error like any other, and
// the module and the engine go on.
import { createPrivateKey, sign } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { Fetch } from "@/lib/e2ee/api";
import { fromB64u, putFrames, readFrames, toB64u, utf8 } from "@/lib/e2ee/bytes";
import { DeviceNotCertifiedError } from "@/lib/e2ee/errors";
import { MockE2eeService } from "@/lib/e2ee/mock-service";
import { Vault } from "@/lib/e2ee/vault";
import type { Mls } from "@/lib/e2ee/wasm/pkg/mls";
import { approve, asUser, bytes, loadModule, newBrowser, openTab, provision, str } from "./e2ee-browser-fakes";

/** An X-Wing public key: ML-KEM-768 (1184 bytes), then X25519 (32). */
const KEY_BYTES = 1216;
const GROUP = utf8("group");

/** An MLS vector: its length as a varint (RFC 9420, section 2.1.2), then its bytes. */
function vector(body: Uint8Array): Buffer {
  const n = body.length;
  const head = n < 64 ? [n] : n < 16384 ? [0x40 | (n >> 8), n & 0xff] : [0x80 | (n >>> 24), (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  return Buffer.concat([Buffer.from(head), body]);
}

class Reader {
  at = 0;
  constructor(private buf: Uint8Array) {}
  take(n: number): Uint8Array {
    this.at += n;
    return this.buf.subarray(this.at - n, this.at);
  }
  vector(): Uint8Array {
    const size = 1 << (this.buf[this.at] >> 6);
    const [first, ...rest] = this.take(size);
    return this.take(rest.reduce((n, b) => n * 256 + b, first & 0x3f));
  }
}

/** The key a device signs with, out of its own state: what a member who writes their own client has anyway. */
function signingKey(state: Uint8Array) {
  const [, , ...values] = readFrames(state.subarray(4));
  for (let i = 0; i < values.length; i += 2) {
    if (!Buffer.from(values[i]).includes("SignatureKeyPair")) continue;
    const pair = JSON.parse(Buffer.from(values[i + 1]).toString()) as { private: number[] };
    const seed = Buffer.from(pair.private).subarray(0, 32);
    return createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  }
  throw new Error("no signing key in the state");
}

/** `keyPackage` with its init key or its leaf's encryption key cut to a length, signed again by its device (RFC 9420, sections 7.2 and 10). */
function cut(keyPackage: Uint8Array, state: Uint8Array, lengths: { init?: number; leaf?: number }): Uint8Array {
  const key = signingKey(state);
  const signed = (label: string, content: Uint8Array) => vector(sign(null, Buffer.concat([vector(utf8(`MLS 1.0 ${label}`)), vector(content)]), key));
  const r = new Reader(keyPackage);
  const suite = r.take(4);
  const initKey = r.vector();
  const leafKey = r.vector();
  expect([initKey.length, leafKey.length]).toEqual([KEY_BYTES, KEY_BYTES]);
  const from = r.at;
  r.vector(); // the signature key
  r.take(2); // a basic credential
  r.vector();
  for (let i = 0; i < 5; i++) r.vector(); // the capabilities
  expect(r.take(1)[0]).toBe(1); // a leaf of a key package, so a lifetime follows
  r.take(16);
  r.vector(); // the leaf's extensions
  const rest = keyPackage.subarray(from, r.at);
  r.vector(); // the leaf's signature
  const extensions = vector(r.vector());
  const leaf = Buffer.concat([vector(leafKey.subarray(0, lengths.leaf ?? KEY_BYTES)), rest]);
  const whole = Buffer.concat([suite, vector(initKey.subarray(0, lengths.init ?? KEY_BYTES)), leaf, signed("LeafNodeTBS", leaf), extensions]);
  return new Uint8Array(Buffer.concat([whole, signed("KeyPackageTBS", whole)]));
}

/** `fn` has to refuse. A module that stopped throws WebAssembly's own error, and that is no refusal. */
function refused(fn: () => unknown) {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(Error);
  expect(thrown).not.toBeInstanceOf(WebAssembly.RuntimeError);
}

const LENGTHS = [0, 1, 32, 1183, 1184, 1215];

describe("a key package with a key that is too short", () => {
  let owner: Mls;
  const device = async (name: string) => {
    const mls = new (await loadModule())(null) as Mls;
    mls.init_identity(utf8(name));
    return mls;
  };
  const packageOf = (mls: Mls, lengths: { init?: number; leaf?: number }) => cut(readFrames(mls.key_packages(1, false))[1], mls.export_state(), lengths);

  beforeEach(async () => {
    owner = await device("owner");
    owner.create_group(GROUP);
  });

  it("is made here as its device would make it: with both keys whole the device is added and reads the group", async () => {
    const guest = await device("guest");
    const [, welcome] = readFrames(owner.add_members(GROUP, putFrames([packageOf(guest, {})])));
    owner.merge_pending(GROUP);
    guest.join(welcome);
    expect(str(guest.process(GROUP, owner.encrypt(GROUP, bytes("hello"))).subarray(1))).toBe("hello");
  });

  // The init key opens the welcome. The leaf's goes into the tree, and every commit after that seals to it
  describe.each(["init", "leaf"] as const)("in its %s key", (which) => {
    it.each(LENGTHS)("is refused with an error at %i bytes, and the next device is added", async (length) => {
      const guest = await device("guest");
      const short = packageOf(guest, { [which]: length });
      refused(() => owner.add_members(GROUP, putFrames([short])));
      refused(() => owner.inspect_key_package(short));
      expect(owner.epoch(GROUP)).toBe(0n);
      owner.add_members(GROUP, putFrames([packageOf(guest, {})]));
      expect(owner.merge_pending(GROUP)).toBe(1n);
    });
  });
});

describe("somebody who asks to join with such a key package", () => {
  it("is not added, and the owner's device goes on without a reload", async () => {
    const service = new MockE2eeService();
    service.addMember("s1", "alice", "OWNER");
    service.addMember("s1", "bob");
    service.addMember("s1", "carol");
    const bobBrowser = newBrowser();
    const bob = await openTab(bobBrowser, asUser(service, "bob"), { profile: "bob" });
    const carol = await openTab(newBrowser(), asUser(service, "carol"), { profile: "carol" });
    await provision(bob);
    const { deviceId: carolDevice } = await provision(carol);
    const sealed = (await bobBrowser.store.read("bob"))!;
    const [, state] = readFrames(await new Vault(bobBrowser.keys).open("bob", sealed));

    // Bob's own client published it; the server cannot tell, and hands it out
    const fetch: Fetch = async (input, init) => {
      const response = await asUser(service, "alice")(input, init);
      if (!String(input).includes("/users/bob/key-packages/claim")) return response;
      const body = (await response.json()) as { devices: { keyPackage: string }[] };
      for (const d of body.devices) d.keyPackage = toB64u(cut(fromB64u(d.keyPackage), state, { init: 32 }));
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    const a = await openTab(newBrowser(), fetch, { profile: "alice" });
    await provision(a);
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, "bob");
    await approve(a, groupId, "carol");
    await bob.requestJoin(groupId);
    await carol.requestJoin(groupId);

    await expect(a.addDevices(groupId, "bob")).rejects.toThrow(DeviceNotCertifiedError);
    // What opening the server does with everybody who asked: Bob is passed over, and Carol behind him gets in
    expect((await a.admitPending(groupId)).added).toEqual([carolDevice]);
    await a.send(groupId, bytes("still here"));
  });

  // Bob's laptop and phone: the phone's own client publishes a key nothing can be sealed to
  async function bobWithTwo(badPhone: (keyPackage: string, state: Uint8Array) => string) {
    const service = new MockE2eeService();
    service.addMember("s1", "alice", "OWNER");
    service.addMember("s1", "bob");
    const laptop = await openTab(newBrowser(), asUser(service, "bob"), { profile: "bob" });
    const { deviceId: laptopDevice, recoveryKey } = await provision(laptop);
    const phoneBrowser = newBrowser();
    const phone = await openTab(phoneBrowser, asUser(service, "bob"), { profile: "bob" });
    await phone.open();
    await phone.restoreWithRecoveryKey(recoveryKey!);
    const phoneDevice = ((await phone.open()) as { deviceId: string }).deviceId;
    const [, state] = readFrames(await new Vault(phoneBrowser.keys).open("bob", (await phoneBrowser.store.read("bob"))!));
    const claims: string[][] = [];
    const fetch: Fetch = async (input, init) => {
      const response = await asUser(service, "alice")(input, init);
      if (!String(input).includes("/users/bob/key-packages/claim")) return response;
      const body = (await response.json()) as { devices: { deviceId: string; keyPackage: string }[] };
      claims.push(body.devices.map((d) => d.deviceId));
      for (const d of body.devices) if (d.deviceId === phoneDevice) d.keyPackage = badPhone(d.keyPackage, state);
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    const a = await openTab(newBrowser(), fetch, { profile: "alice" });
    await provision(a);
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, "bob");
    return { a, groupId, laptopDevice, phoneDevice, claims };
  }

  it("keeps out that device and not the person's other one, now or at the next try", async () => {
    const { a, groupId, laptopDevice, phoneDevice, claims } = await bobWithTwo((kp, state) => toB64u(cut(fromB64u(kp), state, { leaf: 32 })));
    expect(await a.addDevices(groupId, "bob")).toMatchObject({ added: [laptopDevice], missing: [phoneDevice] });
    await a.send(groupId, bytes("to the laptop"));
    expect(await a.addDevices(groupId, "bob")).toMatchObject({ added: [], missing: [phoneDevice] });
    // The good device is in, so its one-time key packages are not used up by the tries for the other
    expect(claims).toEqual([expect.arrayContaining([laptopDevice, phoneDevice]), [phoneDevice]]);
  });

  it("with one seat left, the seat goes to a device that can be let in and is not spent on the refused one", async () => {
    const service = new MockE2eeService();
    service.addMember("s1", "alice", "OWNER");
    service.addMember("s1", "bob");
    const first = await openTab(newBrowser(), asUser(service, "bob"), { profile: "bob" });
    const { recoveryKey } = await provision(first);
    for (let more = 0; more < 2; more++) {
      const tab = await openTab(newBrowser(), asUser(service, "bob"), { profile: "bob" });
      await tab.open();
      await tab.restoreWithRecoveryKey(recoveryKey!);
    }
    const claims: string[][] = [];
    let bad = "";
    const fetch: Fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/commits") && init?.method === "POST" && JSON.parse(String(init.body)).adds?.length > 1)
        return new Response(JSON.stringify({ error: "Full", code: "group_full" }), { status: 409, headers: { "content-type": "application/json" } });
      const response = await asUser(service, "alice")(input, init);
      if (!url.includes("/users/bob/key-packages/claim")) return response;
      const body = (await response.json()) as { devices: { deviceId: string; keyPackage: string }[] };
      claims.push(body.devices.map((d) => d.deviceId));
      // The first one asked for is the one whose key package is broken, so that it is also the one a single try would take
      bad ||= (JSON.parse(String(init!.body)) as { deviceIds: string[] }).deviceIds[0];
      for (const d of body.devices) if (d.deviceId === bad) d.keyPackage = toB64u(fromB64u(d.keyPackage).slice(0, 40));
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    const a = await openTab(newBrowser(), fetch, { profile: "alice" });
    await provision(a);
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, "bob");
    const { added, missing } = await a.addDevices(groupId, "bob");
    expect(claims.map((c) => c.length)).toEqual([3, 1]);
    expect(added).toEqual(claims[1]);
    expect(added).not.toContain(bad);
    expect(missing).toEqual([bad]);
  });

  it("but a key package that is somebody else's still stops the whole addition: that is the server's doing", async () => {
    const other = new (await loadModule())(null) as Mls;
    other.init_identity(utf8("mallory"));
    const { a, groupId } = await bobWithTwo(() => toB64u(readFrames(other.key_packages(1, false))[1]));
    await expect(a.addDevices(groupId, "bob")).rejects.toThrow("another device than the server said");
  });

  /** Alice's client, for whom the server's list of Bob's devices is changed on the way. */
  async function aliceSeeing(change: (devices: { deviceId: string; certificate: string }[], foreign: string) => void) {
    const service = new MockE2eeService();
    service.addMember("s1", "alice", "OWNER");
    service.addMember("s1", "bob");
    const b = await openTab(newBrowser(), asUser(service, "bob"), { profile: "bob" });
    const { deviceId } = await provision(b);
    let on = false;
    const fetch: Fetch = async (input, init) => {
      const response = await asUser(service, "alice")(input, init);
      if (!on || !String(input).endsWith("/users/bob/devices")) return response;
      const body = (await response.json()) as { devices: { deviceId: string; certificate: string }[] };
      const own = (await (await asUser(service, "alice")("/api/e2ee/users/alice/devices")).json()) as typeof body;
      change(body.devices, own.devices[0].certificate);
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    const a = await openTab(newBrowser(), fetch, { profile: "alice" });
    await provision(a);
    const { groupId } = await a.createGroup("s1");
    await approve(a, groupId, "bob");
    on = true;
    return { a, groupId, deviceId };
  }

  it("is let in when the server still lists an old device that the person's signed list does not name", async () => {
    // Signed by another identity, as a device is from before its person started over
    const { a, groupId, deviceId } = await aliceSeeing((devices, foreign) => devices.unshift({ deviceId: crypto.randomUUID(), certificate: foreign }));
    expect(await a.addDevices(groupId, "bob")).toMatchObject({ added: [deviceId] });
  });

  it("but not with a certificate that does not check for a device the signed list names", async () => {
    const { a, groupId } = await aliceSeeing((devices, foreign) => void (devices[0].certificate = foreign));
    await expect(a.addDevices(groupId, "bob")).rejects.toThrow();
  });
});
