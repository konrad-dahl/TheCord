// @vitest-environment node
// The server's part of end-to-end encrypted direct messages, on the real routes with the in-memory database of the e2ee tests: a
// conversation is bound to a group once, the other person's devices may join only that group, a message is told to the two people
// with the group and its number and nothing more, a block ends sending, the list holds metadata only, the person's own group is
// kept, and the plaintext send refuses while a group stands.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, makeDevice, noise, people, session, type Who } from "./e2ee-helpers";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb>, blocked: new Set<string>() }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));
// Whether two people share a server is the e2ee fake's `member` table; a block is a pair in a set
vi.mock("@/lib/direct", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/direct")>()),
  mayMessage: async (a: string, b: string) => {
    const servers = (id: string) => db.current.tables.member.rows.filter((m) => m.userId === id).map((m) => m.serverId);
    return servers(a).some((s) => servers(b).includes(s)) && !db.blocked.has([a, b].sort().join("|"));
  },
}));

import * as devices from "@/app/api/e2ee/devices/route";
import * as groups from "@/app/api/e2ee/groups/route";
import * as commits from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as messages from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as direct from "@/app/api/e2ee/direct/route";
import * as directOne from "@/app/api/e2ee/direct/[conversationId]/route";
import * as selfGroup from "@/app/api/e2ee/self-group/route";
import * as plaintextSend from "@/app/api/conversations/[id]/messages/route";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";

const BASE = "http://localhost/api/e2ee";
type Device = ReturnType<typeof makeDevice>;

beforeEach(() => {
  db.current = createFakeE2eeDb();
  db.blocked.clear();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push(
    { id: "m1", userId: people.alice.id, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: "s1", role: "GUEST" },
    { id: "m3", userId: people.carol.id, serverId: "s1", role: "GUEST" },
    { id: "m4", userId: people.dave.id, serverId: "s2", role: "OWNER" },
  );
  const [one, two] = [people.alice.id, people.bob.id].sort();
  db.current.tables.conversation.rows.push({ id: "conv-ab", userOneId: one, userTwoId: two }, { id: "conv-ac", userOneId: people.alice.id, userTwoId: people.carol.id });
});
afterEach(() => vi.unstubAllEnvs());

async function register(who: Who): Promise<Device> {
  const d = makeDevice();
  const r = await call(devices.POST, who, { method: "POST", url: `${BASE}/devices`, body: d });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return d;
}
async function makeGroup(who: Who, d: Device, serverId?: string): Promise<string> {
  const r = await call(groups.POST, who, { method: "POST", url: `${BASE}/groups`, body: { deviceId: d.deviceId, ...(serverId ? { serverId } : {}) } });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.groupId;
}
const bind = (who: Who, conversationId: string, groupId: string, deviceId: string) =>
  call(directOne.PUT, who, { method: "PUT", url: `${BASE}/direct/${conversationId}`, params: { conversationId }, body: { groupId, deviceId } });
const send = (who: Who, groupId: string, deviceId: string, epoch = 0, clientId = randomUUID()) =>
  call(messages.POST, who, { method: "POST", url: `${BASE}/groups/${groupId}/messages`, params: { groupId }, body: { deviceId, epoch, clientId, ciphertext: b64(noise(120)) } });
const commitAdding = (who: Who, groupId: string, deviceId: string, epoch: number, add: string) =>
  call(commits.POST, who, { method: "POST", url: `${BASE}/groups/${groupId}/commits`, params: { groupId }, body: { deviceId, epoch, commit: b64(noise(200)), welcome: b64(noise(300)), adds: [{ deviceId: add }], removes: [] } });

async function pair() {
  const a = await register("alice");
  const b = await register("bob");
  const groupId = await makeGroup("alice", a);
  expect((await bind("alice", "conv-ab", groupId, a.deviceId)).status).toBe(201);
  return { a, b, groupId };
}

describe("binding a group to a conversation", () => {
  it("is done once, by a participant, with a group of theirs that belongs to no server", async () => {
    const a = await register("alice");
    const groupId = await makeGroup("alice", a);
    const first = await bind("alice", "conv-ab", groupId, a.deviceId);
    expect(first).toMatchObject({ status: 201, data: { conversationId: "conv-ab", groupId } });
    expect((await bind("alice", "conv-ab", groupId, a.deviceId)).status).toBe(200);

    const other = await makeGroup("alice", a);
    const clash = await bind("alice", "conv-ab", other, a.deviceId);
    expect(clash).toMatchObject({ status: 409, data: { groupId } });
  });

  it("refuses a stranger, a group of a server, a device that is not in the group, and two people who may not message each other", async () => {
    const a = await register("alice");
    const c = await register("carol");
    const groupId = await makeGroup("alice", a);
    expect((await bind("carol", "conv-ab", await makeGroup("carol", c), c.deviceId)).status).toBe(404);
    expect((await bind("alice", "conv-ab", await makeGroup("alice", a, "s1"), a.deviceId)).status).toBe(404);
    expect((await bind("alice", "conv-ab", groupId, c.deviceId)).status).toBe(403);
    expect((await bind("alice", "nope", groupId, a.deviceId)).status).toBe(404);
    db.blocked.add([people.alice.id, people.bob.id].sort().join("|"));
    expect((await bind("alice", "conv-ab", groupId, a.deviceId)).status).toBe(403);
    expect(db.current.tables.e2eeDirect.rows).toHaveLength(0);
  });

  it("answers 404 while the switch is off, and for no one signed in", async () => {
    vi.stubEnv("E2EE_ENABLED", "");
    expect((await call(direct.GET, "alice", { url: `${BASE}/direct` })).status).toBe(404);
    vi.stubEnv("E2EE_ENABLED", "true");
    expect((await call(direct.GET, undefined, { url: `${BASE}/direct` })).status).toBe(401);
  });
});

describe("who may join the group", () => {
  it("takes a device of the conversation's other person, and of no one else", async () => {
    const { a, b, groupId } = await pair();
    const c = await register("carol");
    expect((await commitAdding("alice", groupId, a.deviceId, 0, c.deviceId)).status).toBe(403);
    expect((await commitAdding("alice", groupId, a.deviceId, 0, b.deviceId)).status).toBe(201);
    expect(db.current.tables.e2eeGroupMember.rows.filter((m) => m.groupId === groupId).map((m) => m.userId).sort()).toEqual([people.alice.id, people.bob.id].sort());
  });

  it("does not take the other person's device into a group that is bound to no conversation", async () => {
    const a = await register("alice");
    const b = await register("bob");
    const groupId = await makeGroup("alice", a);
    expect((await commitAdding("alice", groupId, a.deviceId, 0, b.deviceId)).status).toBe(403);
  });
});

describe("a message", () => {
  it("is told to both people with its group, number, epoch, time and ciphertext, never a sender, a name or a kind", async () => {
    const { a, b, groupId } = await pair();
    expect((await commitAdding("alice", groupId, a.deviceId, 0, b.deviceId)).status).toBe(201);
    const heard: Record<string, DirectEvent[]> = { alice: [], bob: [], carol: [] };
    const stop = (["alice", "bob", "carol"] as const).map((who) => subscribeUser(people[who].id, (e) => heard[who].push(e)));
    const r = await send("alice", groupId, a.deviceId, 1);
    stop.forEach((f) => f());
    expect(r.status).toBe(201);
    const ciphertext = db.current.tables.e2eeMessage.rows[0].ciphertext.toString("base64url");
    expect(heard.alice).toEqual([{ type: "e2ee.message", createdAt: db.current.tables.e2eeMessage.rows[0].createdAt.toISOString(), groupId, seq: 1, epoch: 1, ciphertext }]);
    expect(heard.bob).toEqual(heard.alice);
    expect(heard.carol).toEqual([]);
    expect(Object.keys(heard.bob[0]).sort()).toEqual(["ciphertext", "createdAt", "epoch", "groupId", "seq", "type"]);
  });

  it("is refused once one of the two blocked the other, as a plaintext send is", async () => {
    const { a, b, groupId } = await pair();
    await commitAdding("alice", groupId, a.deviceId, 0, b.deviceId);
    db.blocked.add([people.alice.id, people.bob.id].sort().join("|"));
    expect((await send("alice", groupId, a.deviceId, 1)).status).toBe(403);
    expect((await send("alice", groupId, a.deviceId, 1)).data.error).toBe("You cannot message this person");
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);
  });

  it("leaves no text anywhere the server keeps: the dump holds no word of what was said", async () => {
    const { a, b, groupId } = await pair();
    await commitAdding("alice", groupId, a.deviceId, 0, b.deviceId);
    await send("alice", groupId, a.deviceId, 1);
    expect(db.current.dump()).not.toMatch(/Anna|Bertil|hello/i);
  });
});

describe("the list and the person's own group", () => {
  it("lists the encrypted conversations with the number of the newest message, and nothing about its content", async () => {
    const { a, b, groupId } = await pair();
    await commitAdding("alice", groupId, a.deviceId, 0, b.deviceId);
    await send("alice", groupId, a.deviceId, 1);
    await send("alice", groupId, a.deviceId, 1);
    const mine = await call(direct.GET, "alice", { url: `${BASE}/direct` });
    expect(mine.data).toEqual({ conversations: [{ conversationId: "conv-ab", groupId, otherUserId: people.bob.id, lastSeq: 2 }], selfGroupId: null });
    const theirs = await call(direct.GET, "bob", { url: `${BASE}/direct` });
    expect(theirs.data.conversations[0]).toMatchObject({ conversationId: "conv-ab", otherUserId: people.alice.id, lastSeq: 2 });
    expect((await call(direct.GET, "carol", { url: `${BASE}/direct` })).data.conversations).toEqual([]);
  });

  it("keeps one group of the person's own devices, holding only their devices", async () => {
    const a = await register("alice");
    const b = await register("bob");
    const own = await makeGroup("alice", a);
    const put = (who: Who, groupId: string, deviceId: string) => call(selfGroup.PUT, who, { method: "PUT", url: `${BASE}/self-group`, body: { groupId, deviceId } });
    expect((await call(selfGroup.GET, "alice", { url: `${BASE}/self-group` })).data).toEqual({ groupId: null });
    expect((await put("alice", own, a.deviceId)).status).toBe(201);
    expect((await put("alice", own, a.deviceId)).status).toBe(200);
    expect((await call(selfGroup.GET, "alice", { url: `${BASE}/self-group` })).data).toEqual({ groupId: own });
    const second = await makeGroup("alice", a);
    expect(await put("alice", second, a.deviceId)).toMatchObject({ status: 409, data: { groupId: own } });
    // A group with someone else's device in it is not a group of one's own
    const g = await makeGroup("bob", b);
    db.current.tables.e2eeGroupMember.rows.push({ groupId: g, deviceId: a.deviceId, userId: people.alice.id, addedEpoch: BigInt(0) });
    expect((await put("bob", g, b.deviceId)).status).toBe(403);
    expect((await call(direct.GET, "alice", { url: `${BASE}/direct` })).data.selfGroupId).toBe(own);
  });
});

describe("the plaintext route", () => {
  const sendPlain = (who: Who, id: string) =>
    call(plaintextSend.POST, who, { method: "POST", url: `http://localhost/api/conversations/${id}/messages`, params: { id }, headers: { origin: "http://localhost" }, body: { clientId: randomUUID(), content: "hello", sequence: 1 } });

  it("refuses a message in a conversation that has a group, and says to send it encrypted", async () => {
    await pair();
    const refused = await sendPlain("alice", "conv-ab");
    expect(refused).toMatchObject({ status: 409, data: { code: "end_to_end_required" } });
  });

  it("is refused for a conversation without a group too: from the cut-over no plaintext is stored", async () => {
    // conv-ac is bound to nothing; the switch-on freeze answers before the route's own checks
    const r = await sendPlain("alice", "conv-ac").catch((error) => ({ status: 500, data: { error: String(error) } }));
    expect(r.data?.code).toBe("end_to_end_required");
  });
});

describe("the server's part of the data export", () => {
  it("lists the encrypted conversations with an index of their ciphertexts, and nothing readable", async () => {
    const { encryptedConversationsExport } = await import("@/lib/e2ee-server/export");
    const { a, b, groupId } = await pair();
    await commitAdding("alice", groupId, a.deviceId, 0, b.deviceId);
    await send("alice", groupId, a.deviceId, 1);
    await send("bob", groupId, b.deviceId, 1);
    const mine = await encryptedConversationsExport(people.alice.id);
    expect(mine?.conversations).toHaveLength(1);
    const [c] = mine!.conversations;
    expect(c).toMatchObject({ conversationId: "conv-ab", groupId, otherUserId: people.bob.id, epoch: 1, messages: 2 });
    expect(c.ciphertexts.map((x) => x.seq)).toEqual([1, 2]);
    expect(c.ciphertexts[0]).toMatchObject({ bytes: 120, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(mine!.note).toMatch(/end-to-end encrypted/);
    expect((await encryptedConversationsExport(people.carol.id))?.conversations).toEqual([]);
    vi.stubEnv("E2EE_ENABLED", "");
    expect(await encryptedConversationsExport(people.alice.id)).toBeNull();
  });
});
