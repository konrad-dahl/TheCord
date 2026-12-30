// @vitest-environment node
// Who hears of a change to an encrypted group that a call takes its keys from: `e2ee.epoch` after every stored commit, to the
// people with a device in the group and nobody else, and `e2ee.removal` to those in a call as well as to the admins. The real
// commit route on the in-memory database, with bytes the server cannot tell from a commit. Only the session is faked.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, noise, people, session, type Who } from "./e2ee-helpers";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

// Ending the call itself is voice-api.test.ts's; here is that revoking a device asks for it
const dropVoiceOfDevice = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/voice-db", async (importActual) => ({ ...(await importActual<typeof import("@/lib/voice-db")>()), dropVoiceOfDevice }));

import * as commits from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as deviceOne from "@/app/api/e2ee/devices/[deviceId]/route";
import { announceRemovals } from "@/lib/e2ee-server/removal";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";

const S = "5ca1e100-0000-4000-8000-000000000009";
const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;
const D = people.dave.id;
const WHO = ["alice", "bob", "carol", "dave"] as const;

let heard: Record<Who, DirectEvent[]>;
let stops: (() => void)[];
const rows = () => db.current.tables;

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  rows().member.rows.push(
    { id: "m1", userId: A, serverId: S, role: "OWNER" },
    { id: "m2", userId: B, serverId: S, role: "GUEST" },
    { id: "m3", userId: C, serverId: S, role: "GUEST" },
    { id: "m4", userId: D, serverId: S, role: "GUEST" },
  );
  rows().channel.rows.push({ id: "voice", serverId: S, name: "talk", isPrivate: false }, { id: "elsewhere", serverId: "other", name: "talk", isPrivate: false });
  heard = { alice: [], bob: [], carol: [], dave: [] };
  stops = WHO.map((who) => subscribeUser(people[who].id, (event) => heard[who].push(event)));
});
afterEach(() => {
  stops.forEach((stop) => stop());
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function device(userId: string): string {
  const id = randomUUID();
  rows().e2eeDevice.rows.push({ id, userId, certificate: Buffer.from(noise(100)), createdAt: new Date(), revokedAt: null });
  return id;
}
function group(serverId: string | null, extra: Record<string, unknown> = {}): string {
  const id = randomUUID();
  rows().e2eeGroup.rows.push({ id, serverId, channelId: null, closedAt: null, closedChannelId: null, restartedAt: null, firstSeq: BigInt(0), unstoredById: null, epoch: BigInt(0), nextSeq: BigInt(0), createdAt: new Date(), ...extra });
  return id;
}
function seat(groupId: string, ...userIds: string[]): string[] {
  return userIds.map((userId) => {
    const deviceId = device(userId);
    rows().e2eeGroupMember.rows.push({ groupId, deviceId, userId, addedEpoch: BigInt(0), cursorSeq: BigInt(0), cursorEpoch: BigInt(0), createdAt: new Date() });
    return deviceId;
  });
}
const inVoice = (userId: string, channelId = "voice") => rows().voiceParticipant.rows.push({ id: randomUUID(), userId, channelId });
const leaveServer = (userId: string) => (rows().member.rows = rows().member.rows.filter((m) => m.userId !== userId));

function commit(who: Who, groupId: string, from: string, change: { adds?: string[]; removes?: string[]; epoch?: number } = {}) {
  const adds = change.adds ?? [];
  const epoch = change.epoch ?? Number(rows().e2eeGroup.rows.find((g) => g.id === groupId)!.epoch);
  return call(commits.POST, who, {
    method: "POST",
    url: `http://localhost/api/e2ee/groups/${groupId}/commits`,
    params: { groupId },
    body: { deviceId: from, epoch, commit: b64(noise(100)), adds: adds.map((deviceId) => ({ deviceId })), removes: change.removes ?? [], ...(adds.length ? { welcome: b64(noise(300)) } : {}) },
  });
}
const moved = (groupId: string, epoch: number) => ({ type: "e2ee.epoch", groupId, epoch });
const epochs = (who: Who) => heard[who].filter((event) => event.type === "e2ee.epoch");
const nothing = { alice: [], bob: [], carol: [], dave: [] };

describe("e2ee.epoch", () => {
  it("tells each person with a device in the group once, with the group and the new epoch and nothing else", async () => {
    const groupId = group(S);
    // Two devices of bob; carol and dave are members of the server with no device in the group
    const [alice] = seat(groupId, A, B, B);
    expect((await commit("alice", groupId, alice)).status).toBe(201);
    expect(heard).toEqual({ alice: [moved(groupId, 1)], bob: [moved(groupId, 1)], carol: [], dave: [] });
    expect((await commit("alice", groupId, alice)).status).toBe(201);
    expect(epochs("bob")).toEqual([moved(groupId, 1), moved(groupId, 2)]);
  });

  it("tells a person who was just added, and not one whose device the commit took out", async () => {
    const groupId = group(S);
    const [alice, , carol] = seat(groupId, A, B, C);
    expect((await commit("alice", groupId, alice, { adds: [device(D)], removes: [carol] })).status).toBe(201);
    expect(epochs("alice")).toEqual([moved(groupId, 1)]);
    expect(epochs("bob")).toEqual([moved(groupId, 1)]);
    expect(epochs("dave")).toEqual([moved(groupId, 1)]);
    expect(heard.carol).toEqual([]);
  });

  it("does not tell a person who no longer qualifies while their leaf is still in the group", async () => {
    const groupId = group(S);
    const [alice] = seat(groupId, A, B, C);
    leaveServer(C);
    expect((await commit("alice", groupId, alice)).status).toBe(201);
    expect(heard).toEqual({ alice: [moved(groupId, 1)], bob: [moved(groupId, 1)], carol: [], dave: [] });
  });

  it("tells the people of a group with no server", async () => {
    const groupId = group(null);
    const [bob] = seat(groupId, B, D);
    expect((await commit("bob", groupId, bob)).status).toBe(201);
    expect(heard).toEqual({ alice: [], bob: [moved(groupId, 1)], carol: [], dave: [moved(groupId, 1)] });
  });

  it("says nothing of a refused commit, the one refused inside the transaction included", async () => {
    const groupId = group(S);
    const [alice, bob] = seat(groupId, A, B);
    expect((await commit("bob", groupId, bob)).status).toBe(403);
    expect((await commit("alice", groupId, alice, { epoch: 7 })).status).toBe(409);
    expect((await commit("alice", groupId, alice, { removes: [randomUUID()] })).status).toBe(400);
    expect((await commit("alice", groupId, alice, { adds: [bob] })).status).toBe(409);
    rows().e2eeGroup.rows[0].closedAt = new Date();
    expect((await commit("alice", groupId, alice)).status).toBe(409);
    expect(rows().e2eeCommit.rows).toEqual([]);
    expect(heard).toEqual(nothing);
  });

  it("answers a stored commit as stored when the people cannot be read for the notice", async () => {
    const groupId = group(S);
    const [alice] = seat(groupId, A, B);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const table = rows().e2eeGroupMember;
    const real = table.findMany;
    vi.spyOn(table, "findMany").mockImplementation(async (query) => {
      if (rows().e2eeCommit.rows.length > 0) throw new Error("database gone");
      return real(query);
    });
    expect((await commit("alice", groupId, alice)).status).toBe(201);
    expect(logged).toHaveBeenCalled();
    expect(heard).toEqual(nothing);
  });
});

describe("revoking a device", () => {
  const revoke = (who: Who, deviceId: string) => call(deviceOne.DELETE, who, { method: "DELETE", params: { deviceId } });

  it("ends the call it is in and tells the others in one, whose devices then block on its leaf", async () => {
    const groupId = group(S);
    const [, bobs] = seat(groupId, A, B, C);
    inVoice(C);
    dropVoiceOfDevice.mockClear();
    expect((await revoke("carol", bobs)).status).toBe(404);
    expect(dropVoiceOfDevice).not.toHaveBeenCalled();
    expect((await revoke("bob", bobs)).status).toBe(200);
    expect(dropVoiceOfDevice).toHaveBeenCalledExactlyOnceWith(B, bobs);
    expect(heard.carol).toEqual([{ type: "e2ee.removal", groupId }]);
  });
});

describe("e2ee.removal and the people in a call", () => {
  const owed = (groupId: string) => ({ type: "e2ee.removal", groupId });

  it("tells the admins and those in a voice room of the server who have a device in its group", async () => {
    const groupId = group(S);
    seat(groupId, A, B, C);
    // bob is in a call, carol was removed while in one, dave is in one with no device in the group
    inVoice(B);
    inVoice(C);
    inVoice(D);
    leaveServer(C);
    expect(await announceRemovals({ serverId: S })).toBe(1);
    expect(heard).toEqual({ alice: [owed(groupId)], bob: [owed(groupId)], carol: [], dave: [] });
  });

  it("does not tell a member who is in no call, or in a call of another server", async () => {
    const groupId = group(S);
    seat(groupId, A, B, C);
    inVoice(B, "elsewhere");
    leaveServer(C);
    await announceRemovals({ serverId: S });
    expect(heard).toEqual({ alice: [owed(groupId)], bob: [], carol: [], dave: [] });
  });

  it("tells them when a device or an account went and no row names what is owed", async () => {
    const groupId = group(S);
    seat(groupId, A, B);
    inVoice(B);
    await announceRemovals({ groupIds: [groupId] });
    expect(heard).toEqual({ alice: [owed(groupId)], bob: [owed(groupId)], carol: [], dave: [] });
  });

  it("keeps a private channel's group to its admins: calls take no keys from it", async () => {
    rows().channel.rows.push({ id: "private", serverId: S, name: "board", isPrivate: true });
    for (const memberId of ["m1", "m2", "m3"]) rows().channelMember.rows.push({ channelId: "private", memberId });
    const groupId = group(S, { channelId: "private" });
    seat(groupId, A, B, C);
    inVoice(B);
    rows().channelMember.rows = rows().channelMember.rows.filter((r) => r.memberId !== "m3");
    await announceRemovals({ serverId: S });
    expect(heard).toEqual({ alice: [owed(groupId)], bob: [], carol: [], dave: [] });
  });
});
