// @vitest-environment node
// The key of an encrypted call as the engine makes it (engine.voiceKey): the real engines and the real wasm module on the real
// /api/e2ee routes over the in-memory database, with only the session faked. Two devices agree, a commit moves both, and a device
// that must not send is told so.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { letIn, newBrowser, openApproved, openTab, provision, type Browser } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import type { Fetch } from "@/lib/e2ee/api";
import type { E2eeEngine } from "@/lib/e2ee/engine";
import { createHandler } from "@/lib/e2ee/handler";
import type { VoiceEpochKey } from "@/lib/voice/types";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const S = "s1";
const ROOM = "44444444-aaaa-4444-8444-444444444444";
const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;

type Intercept = Parameters<typeof routeFetch>[1];
interface Person {
  engine: E2eeEngine;
  browser: Browser;
  deviceId: string;
}

const rows = () => db.current.tables;

async function first(who: Who): Promise<Person> {
  const browser = newBrowser();
  const engine = await openTab(browser, routeFetch(who), { profile: who });
  const { deviceId } = await provision(engine);
  return { engine, browser, deviceId };
}

/** The same device as a page opened later has it, on a server that answers as `intercept` says, or through another fetch. */
async function later(who: Who, { browser }: Person, intercept?: Intercept, fetchFn: Fetch = routeFetch(who, intercept)): Promise<E2eeEngine> {
  const engine = await openTab(browser, fetchFn, { profile: who });
  await engine.open();
  return engine;
}

/** Bytes only the key makes: the key itself cannot be read. */
async function fingerprint({ key }: VoiceEpochKey): Promise<string> {
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new Uint8Array() }, key, 256);
  return Buffer.from(bits).toString("hex");
}

let alice: Person;
let bob: Person;
let carol: Person;
let groupId: string;

// Each test sets up several real devices first, which takes seconds on a loaded machine
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

beforeEach(async () => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  rows().member.rows.push({ id: "m1", userId: A, serverId: S, role: "OWNER" }, { id: "m2", userId: B, serverId: S, role: "GUEST" }, { id: "m3", userId: C, serverId: S, role: "GUEST" });
  [alice, bob, carol] = [await first("alice"), await first("bob"), await first("carol")];
  groupId = (await openApproved(alice.engine, S, [A, B, C])).groupId!;
  await bob.engine.channels.open(S);
  await carol.engine.channels.open(S);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const kick = (userId: string) => {
  rows().member.rows = rows().member.rows.filter((m) => m.userId !== userId);
};

describe("the key of a call", () => {
  it("is the same on two devices, another in another room, and cannot be taken out of either", async () => {
    const [a, b] = [await alice.engine.voiceKey(groupId, ROOM), await bob.engine.voiceKey(groupId, ROOM)];
    expect(await fingerprint(b)).toBe(await fingerprint(a));
    expect(b).toMatchObject({ groupId, epoch: a.epoch });
    expect(a).not.toHaveProperty("blocked");
    expect(await fingerprint(await alice.engine.voiceKey(groupId, "another-room"))).not.toBe(await fingerprint(a));
    expect(a.key).toMatchObject({ extractable: false, usages: ["deriveBits"], algorithm: { name: "HKDF" } });
    await expect(crypto.subtle.exportKey("raw", a.key)).rejects.toThrow();
  });

  it("names every certified device of the group with its person, this one first", async () => {
    const { devices } = await bob.engine.voiceKey(groupId, ROOM);
    expect(devices[0]).toEqual({ userId: B, deviceId: bob.deviceId });
    expect(devices).toHaveLength(3);
    expect(devices).toEqual(expect.arrayContaining([{ userId: A, deviceId: alice.deviceId }, { userId: C, deviceId: carol.deviceId }]));
  });

  it("changes on the other device after a commit by one, with one call", async () => {
    const before = await bob.engine.voiceKey(groupId, ROOM);
    await alice.engine.commit(groupId);
    const [a, b] = [await alice.engine.voiceKey(groupId, ROOM), await bob.engine.voiceKey(groupId, ROOM)];
    expect(b.epoch).toBe(before.epoch + 1);
    expect(await fingerprint(b)).not.toBe(await fingerprint(before));
    expect(await fingerprint(b)).toBe(await fingerprint(a));
  });

  it("leaves the chat's messages for the chat", async () => {
    await alice.engine.channels.send(S, ROOM, { text: "said while a call began" });
    await bob.engine.voiceKey(groupId, ROOM);
    await bob.engine.channels.receive(S, { held: true });
    expect((await bob.engine.channels.messages(S, ROOM)).map((m) => m.text)).toEqual(["said while a call began"]);
  });

  it("is made of the group of a whole server and of no other", async () => {
    const { groupId: own } = await alice.engine.createGroup();
    await expect(alice.engine.voiceKey(own, ROOM)).rejects.toThrow("whole server");
    rows().channel.rows.push({ id: "private", serverId: S, name: "board", isPrivate: true });
    rows().channelMember.rows.push({ channelId: "private", memberId: "m1" });
    const { groupId: board } = await alice.engine.createGroup(S, "private");
    await expect(alice.engine.voiceKey(board, ROOM)).rejects.toThrow("whole server");
  });

  it("is a method the page may ask the worker for", async () => {
    const handle = createHandler(async () => bob.engine);
    await handle({ id: 1, method: "start", args: [{ enabled: true, profile: "bob" }] });
    expect(await handle({ id: 2, method: "voiceKey", args: [groupId, ROOM] })).toMatchObject({ id: 2, ok: true, value: { groupId } });
  });
});

describe("a device that must not send", () => {
  /** Bob's way to a server that takes no commit now: it stores none. */
  const refuseCommits: Fetch = async (input, init) =>
    init?.method === "POST" && String(input).endsWith("/commits") ? new Response(JSON.stringify({ error: "Too many commits" }), { status: 429 }) : routeFetch("bob")(input, init);

  it("does not wait for an admin when a member was removed: it takes them out itself, and they get no key", async () => {
    const before = await bob.engine.voiceKey(groupId, ROOM);
    kick(C);
    const after = await bob.engine.voiceKey(groupId, ROOM);
    expect(after.epoch).toBe(before.epoch + 1);
    expect(after).not.toHaveProperty("blocked");
    expect(after.devices.map((d) => d.userId)).not.toContain(C);
    expect(await fingerprint(after)).not.toBe(await fingerprint(before));
    await expect(carol.engine.voiceKey(groupId, ROOM)).rejects.toThrow();
  });

  it("is blocked while a removal is owed that it could not commit, and free once it is made", async () => {
    kick(C);
    const stuck = await (await later("bob", bob, undefined, refuseCommits)).voiceKey(groupId, ROOM);
    expect(stuck.blocked).toBe("owed_removal");
    expect(stuck.devices.map((d) => d.userId)).not.toContain(C);
    expect(await (await later("bob", bob)).voiceKey(groupId, ROOM)).not.toHaveProperty("blocked");
  });

  it("is blocked while the group holds a device nothing certifies, which is not to be heard either", async () => {
    // The server says Alice's device is Carol's, whose signed list does not name it
    const dave = people.dave.id;
    rows().member.rows.push({ id: "m4", userId: dave, serverId: S, role: "GUEST" });
    const newcomer = await first("dave");
    await letIn(alice.engine, groupId, dave);
    const lied = await later("dave", newcomer, (path, method, { status, data }) => {
      if (method !== "GET" || path !== `/groups/${groupId}`) return;
      const state = data as { devices: { deviceId: string; userId: string }[] };
      return { status, data: { ...state, devices: state.devices.map((d) => (d.deviceId === alice.deviceId ? { ...d, userId: C } : d)) } };
    });
    const key = await lied.voiceKey(groupId, ROOM);
    expect(key.blocked).toBe("uncertified_device");
    expect(key.unvouched).toEqual([C]);
    expect(key.devices.map((d) => d.deviceId)).not.toContain(alice.deviceId);
    expect(await (await later("dave", newcomer)).voiceKey(groupId, ROOM)).not.toHaveProperty("blocked");
  });
});

describe("a member who takes a device of theirs off their signed list and tells the server nothing", () => {
  /** Dave is let in by Alice, whose device checked his then, and signs a list without his device. */
  let dave: Person;
  const D = people.dave.id;
  beforeEach(async () => {
    rows().member.rows.push({ id: "m4", userId: D, serverId: S, role: "GUEST" });
    dave = await first("dave");
    await letIn(alice.engine, groupId, D);
    // What his own client offers no button for
    const inside = dave.engine as unknown as {
      txn: (mode: string, work: (s: unknown) => Promise<unknown>) => Promise<unknown>;
      publishList: (s: unknown, identity: unknown, change: (now: { deviceId: string }[]) => { deviceId: string }[]) => Promise<unknown>;
      identity: (s: unknown) => Promise<unknown>;
    };
    await inside.txn("exclusive", async (s) => inside.publishList(s, await inside.identity(s), (now) => now.filter((d) => d.deviceId !== dave.deviceId)));
  });

  it("closes the others' microphones, and they are told that it is him", async () => {
    for (const each of [bob, carol]) {
      const key = await each.engine.voiceKey(groupId, ROOM);
      expect(key).toMatchObject({ blocked: "uncertified_device", unvouched: [D] });
      expect(key.devices.map((d) => d.userId)).not.toContain(D);
    }
    expect(await alice.engine.voiceKey(groupId, ROOM)).not.toHaveProperty("blocked");
  });

  it("holds nobody any more once he is removed from the server, with the very next key and no admin's device", async () => {
    const before = await bob.engine.voiceKey(groupId, ROOM);
    kick(D);
    for (const each of [bob, carol]) {
      const key = await each.engine.voiceKey(groupId, ROOM);
      expect(key.epoch).toBe(before.epoch + 1);
      expect(key).not.toHaveProperty("blocked");
      expect(key).not.toHaveProperty("unvouched");
    }
    await expect(dave.engine.voiceKey(groupId, ROOM)).rejects.toThrow();
  });
});

describe("a revoked device, which only an admin's commit takes out of the group", () => {
  /** A second device of Bob's, admitted by Alice's. */
  async function bobsTablet(): Promise<Person> {
    const browser = newBrowser();
    const engine = await openTab(browser, routeFetch("bob"), { profile: "bob" });
    await engine.open();
    const { code } = await engine.requestEnrolment();
    await bob.engine.approveEnrolment(code);
    const { deviceId } = await engine.completeEnrolment();
    await engine.open();
    await alice.engine.addDevices(groupId, B);
    return { engine, browser, deviceId };
  }
  /** The call goes on for this device, which knows of the leaf and does not hear it. */
  const goesOn = (key: VoiceEpochKey, deviceId: string) => {
    expect(key).toMatchObject({ lingering: true });
    expect(key).not.toHaveProperty("blocked");
    expect(key.devices.map((d) => d.deviceId)).not.toContain(deviceId);
  };

  it("closes nobody's microphone while no admin is there, and is out with the next admin's commit", async () => {
    const tablet = await bobsTablet();
    const before = await carol.engine.voiceKey(groupId, ROOM);
    expect(before.devices.map((d) => d.deviceId)).toContain(tablet.deviceId);
    // Bob is a guest: his commit that takes the tablet out is refused
    expect(await bob.engine.revokeDevice(tablet.deviceId)).toEqual({ pending: 1 });

    for (const each of [carol, bob]) goesOn(await each.engine.voiceKey(groupId, ROOM), tablet.deviceId);
    await expect(tablet.engine.voiceKey(groupId, ROOM)).rejects.toThrow();

    const admins = await alice.engine.voiceKey(groupId, ROOM);
    const after = await carol.engine.voiceKey(groupId, ROOM);
    expect(after.epoch).toBe(before.epoch + 1);
    expect(await fingerprint(after)).toBe(await fingerprint(admins));
    for (const key of [admins, after]) {
      expect(key).not.toHaveProperty("lingering");
      expect(key).not.toHaveProperty("blocked");
    }
  });

  /** Dave is let into the group and has not opened it yet: his device has checked nobody. */
  async function newcomer(): Promise<Person> {
    rows().member.rows.push({ id: "m4", userId: people.dave.id, serverId: S, role: "GUEST" });
    const dave = await first("dave");
    await letIn(alice.engine, groupId, people.dave.id);
    return dave;
  }

  it("closes no microphone of a device that never checked it either: its person's signed log named it once", async () => {
    const tablet = await bobsTablet();
    const dave = await newcomer();
    await bob.engine.revokeDevice(tablet.deviceId);
    goesOn(await (await later("dave", dave)).voiceKey(groupId, ROOM), tablet.deviceId);
  });

  it("stops nobody's call when it came and went while they were away", async () => {
    const tablet = await bobsTablet();
    await bob.engine.receive(groupId);
    await bob.engine.revokeDevice(tablet.deviceId);
    goesOn(await carol.engine.voiceKey(groupId, ROOM), tablet.deviceId);
  });

  it("is the same for the device of a deleted account", async () => {
    await bob.engine.voiceKey(groupId, ROOM);
    for (const table of ["e2eeGroupMember", "e2eeDevice", "e2eeKeyLogEntry", "member"] as const) rows()[table].rows = rows()[table].rows.filter((r) => r.userId !== C);
    goesOn(await bob.engine.voiceKey(groupId, ROOM), carol.deviceId);
  });

  it("goes out with a person who was kicked, whom any device takes out", async () => {
    const tablet = await bobsTablet();
    await carol.engine.voiceKey(groupId, ROOM);
    await bob.engine.revokeDevice(tablet.deviceId);
    kick(B);
    const key = await carol.engine.voiceKey(groupId, ROOM);
    expect(key).not.toHaveProperty("blocked");
    expect(key).not.toHaveProperty("lingering");
    expect(key.devices.map((d) => d.userId)).not.toContain(B);
  });

  it("is not what a device is that the server hides and no log ever named: that one blocks", async () => {
    const hidden = await later("dave", await newcomer(), (path, method, { status, data }) => {
      if (method !== "GET" || path !== `/groups/${groupId}`) return;
      const state = data as { devices: { deviceId: string }[] };
      return { status, data: { ...state, devices: state.devices.filter((d) => d.deviceId !== carol.deviceId) } };
    });
    const key = await hidden.voiceKey(groupId, ROOM);
    expect(key.blocked).toBe("uncertified_device");
    expect(key).not.toHaveProperty("lingering");
  });

  it("is an uncertified one when its person takes it off their signed list and the server still lists it (a member can do this alone)", async () => {
    const tablet = await bobsTablet();
    const half: Fetch = async (input, init) => {
      if (init?.method === "DELETE" && String(input).includes("/devices/")) throw new TypeError("offline");
      return routeFetch("bob")(input, init);
    };
    await expect((await later("bob", bob, undefined, half)).revokeDevice(tablet.deviceId)).rejects.toThrow("offline");
    // Carol had not checked the tablet; Alice, who added it, had
    expect((await carol.engine.voiceKey(groupId, ROOM)).blocked).toBe("uncertified_device");
    expect(await alice.engine.voiceKey(groupId, ROOM)).not.toHaveProperty("blocked");
  });
});
