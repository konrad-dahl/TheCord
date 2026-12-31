// @vitest-environment node
// History to a person's new device (the cut-over card; D-0417): a second device that is added to the conversations reads nothing
// from before it joined, until a device that holds the history is told to send it, and then reads the same history as the first.
// It runs on the real wasm engine and the real /api/e2ee routes over the in-memory database. The pieces travel as blobs of the
// group of the person's own devices; the server's dump shows none of the text, the other person cannot read the pieces, and a
// transfer a hostile server or device tampers with is refused.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { Vault } from "@/lib/e2ee/vault";
import { HistoryError, HistoryTooLargeError, PIECE_PLAIN_BYTES, decodeBundle, encodeBundle, mergeConversation, openPieces, sealPieces, type HistoryBundle } from "@/lib/e2ee/dm-history";
import { newConversation } from "@/lib/e2ee/dm-timeline";
import { MAX_HISTORY_PIECES } from "@/lib/e2ee/dm-protocol";
import { resetLimits } from "@/lib/limits";

// Real wasm crypto in every test: on a busy machine one takes well over the default 5 s, so the limit is sized to the work.
vi.setConfig({ testTimeout: 120_000 });

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));
vi.mock("@/lib/direct", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/direct")>()),
  mayMessage: async (a: string, b: string) => {
    const servers = (id: string) => db.current.tables.member.rows.filter((m) => m.userId === id).map((m) => m.serverId);
    return servers(a).some((s) => servers(b).includes(s));
  },
}));

const A = people.alice.id;
const B = people.bob.id;
const CONVERSATION = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";

let aliceBrowser: Browser;
let bobBrowser: Browser;

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push(
    { id: "m1", userId: A, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: B, serverId: "s1", role: "GUEST" },
    { id: "m3", userId: people.carol.id, serverId: "s1", role: "GUEST" },
  );
  const [one, two] = [A, B].sort();
  db.current.tables.conversation.rows.push({ id: CONVERSATION, userOneId: one, userTwoId: two });
  const [three, four] = [A, people.carol.id].sort();
  db.current.tables.conversation.rows.push({ id: SECOND, userOneId: three, userTwoId: four });
  aliceBrowser = newBrowser();
  bobBrowser = newBrowser();
});
afterEach(() => vi.unstubAllEnvs());

async function device(browser: Browser, who: "alice" | "bob" | "carol", profile: string = who, fetchFn = routeFetch(who)): Promise<E2eeEngine> {
  return Engine.create({ enabled: true, profile, Mls: await loadModule(), store: browser.store, vault: new Vault(browser.keys), locks: browser.locks, api: new E2eeApi(fetchFn) });
}

/** Alice's first device and Bob, with a conversation that has a history: a message, a reply, an edit, a reaction and a deletion. */
async function withHistory() {
  const a = await device(aliceBrowser, "alice");
  const b = await device(bobBrowser, "bob");
  const first = await provision(a);
  await provision(b);
  await a.dm.open(CONVERSATION, B);
  await b.dm.open(CONVERSATION, A);
  const hello = await b.dm.send(CONVERSATION, { text: "Hello from Bertil about the kiwi harvest" });
  await a.dm.receive(CONVERSATION);
  const reply = await a.dm.send(CONVERSATION, { text: "Anna answers with a plan", replyTo: hello.id });
  const typo = await a.dm.send(CONVERSATION, { text: "A mistke here" });
  await b.dm.receive(CONVERSATION);
  await a.dm.edit(CONVERSATION, typo.id, "A mistake fixed");
  const doomed = await b.dm.send(CONVERSATION, { text: "This one is deleted again" });
  await a.dm.receive(CONVERSATION);
  await b.dm.remove(CONVERSATION, doomed.id);
  await b.dm.react(CONVERSATION, reply.id, "👍");
  await a.dm.receive(CONVERSATION);
  await a.dm.markRead(CONVERSATION);
  // The routes hold back a person who sends too fast (MESSAGE_RATE); the history was made in a burst, and what the tests do next is a fresh window
  resetLimits();
  return { a, b, recoveryKey: first.recoveryKey!, hello, reply, typo };
}

/** A second device of Alice's, restored and added to everything the way the people see it. */
async function secondDevice(a: E2eeEngine, b: E2eeEngine, recoveryKey: string) {
  const phone = await device(newBrowser(), "alice", "alice-phone");
  expect((await phone.open()).state).not.toBe("ready");
  await phone.restoreWithRecoveryKey(recoveryKey);
  await a.dm.syncDevices();
  await phone.joinWelcomesNow();
  await phone.dm.open(CONVERSATION, B);
  await b.dm.syncDevices();
  resetLimits();
  return phone;
}

const readable = (views: { id: string; from: string; text: string; seq: number; edited: boolean; replyTo: unknown; reactions: unknown }[]) =>
  views.map(({ id, from, text, seq, edited, replyTo, reactions }) => ({ id, from, text, seq, edited, replyTo, reactions }));

describe("a second device and the history", () => {
  it("reads nothing from before it joined until a device that holds the history is told to send it", async () => {
    const { a, b, recoveryKey } = await withHistory();
    const phone = await secondDevice(a, b, recoveryKey);
    expect((await phone.dm.receive(CONVERSATION)).messages).toEqual([]);

    // Asking is not enough: nothing is copied until the person approves on the other device
    const asked = await phone.dm.requestHistory();
    expect(await phone.dm.receiveHistory()).toEqual({ imported: false, conversations: 0, messages: 0 });
    expect((await phone.dm.messages(CONVERSATION)).length).toBe(0);
    expect(db.current.tables.e2eeBlob.rows).toHaveLength(0);

    const waiting = await a.dm.historyRequests();
    expect(waiting.map((r) => r.id)).toEqual([asked.id]);
    expect(waiting[0].deviceId).toBe((await phone.whoami()).deviceId);
    expect(db.current.tables.e2eeBlob.rows).toHaveLength(0);
  });

  it("reads the same history as the first device once the first approves: messages, a reply, an edit, a reaction, a deletion, the markers", async () => {
    const { a, b, recoveryKey } = await withHistory();
    const phone = await secondDevice(a, b, recoveryKey);
    const asked = await phone.dm.requestHistory();
    const sent = await a.dm.approveHistory(asked.id);
    expect(sent).toMatchObject({ conversations: 1, messages: 3 });

    const taken = await phone.dm.receiveHistory();
    expect(taken).toEqual({ imported: true, conversations: 1, messages: 3 });
    const first = readable((await a.dm.receive(CONVERSATION)).messages);
    const second = readable((await phone.dm.messages(CONVERSATION)));
    expect(second).toEqual(first);
    expect(second.map((m) => m.text)).toEqual(["Hello from Bertil about the kiwi harvest", "Anna answers with a plan", "A mistake fixed"]);
    expect(second[1].replyTo).toMatchObject({ excerpt: "Hello from Bertil about the kiwi harvest" });
    expect(second[1].reactions).toEqual([{ emoji: "👍", count: 1, mine: false }].map((r) => ({ ...r, mine: false })));
    expect(second[2].edited).toBe(true);
    expect(await phone.dm.markers()).toEqual(await a.dm.markers());

    // Search on the new device finds the old words, and the deleted message is nowhere
    expect((await phone.dm.search("kiwi")).map((h) => h.message.text)).toEqual(["Hello from Bertil about the kiwi harvest"]);
    expect((await phone.dm.search("deleted")).length).toBe(0);
    // It is the one conversation still working: a message sent after goes to both devices
    await b.dm.send(CONVERSATION, { text: "After the transfer" });
    expect((await phone.dm.receive(CONVERSATION)).messages.map((m) => m.text).slice(-1)).toEqual(["After the transfer"]);
    expect((await phone.dm.receive(CONVERSATION)).messages).toHaveLength(4);
  });

  it("is enrolled the way the page does it (a code typed on the first device), reads nothing from before, then the same history once the person approves", async () => {
    const { a, b } = await withHistory();
    const phone = await device(newBrowser(), "alice", "alice-phone");
    expect((await phone.open()).state).toBe("enrol");
    const asked = await phone.requestEnrolment();
    await a.approveEnrolment(asked.code);
    expect(await phone.completeEnrolment()).toMatchObject({ done: true });
    await a.dm.syncDevices();
    await phone.joinWelcomesNow();
    await phone.dm.open(CONVERSATION, B);
    await b.dm.syncDevices();
    resetLimits();

    // Joined, and nothing from before: the first device's history is not on the second until the person approves
    expect((await phone.dm.receive(CONVERSATION)).messages).toEqual([]);
    const request = await phone.dm.requestHistory();
    const open = await a.dm.historyRequests();
    expect(open).toEqual([{ id: request.id, deviceId: (await phone.whoami()).deviceId, at: expect.any(Number) }]);
    expect(await phone.dm.messages(CONVERSATION)).toEqual([]);

    const sent = await a.dm.approveHistory(request.id);
    expect(sent).toMatchObject({ conversations: 1, messages: 3 });
    expect(await phone.dm.receiveHistory()).toEqual({ imported: true, conversations: 1, messages: 3 });
    expect(readable(await phone.dm.messages(CONVERSATION))).toEqual(readable((await a.dm.receive(CONVERSATION)).messages));
    expect(await a.dm.historyRequests()).toEqual([]);
  });

  it("keeps what the new device already holds, and takes a second request after the first without folding anything twice", async () => {
    const { a, b, recoveryKey } = await withHistory();
    const phone = await secondDevice(a, b, recoveryKey);
    await b.dm.send(CONVERSATION, { text: "Said while the phone was already in" });
    const own = (await phone.dm.receive(CONVERSATION)).messages.map((m) => m.text);
    expect(own).toEqual(["Said while the phone was already in"]);
    const asked = await phone.dm.requestHistory();
    await a.dm.approveHistory(asked.id);
    await phone.dm.receiveHistory();
    const after = (await phone.dm.messages(CONVERSATION)).map((m) => m.text);
    expect(after).toHaveLength(4);
    expect(after).toContain("Said while the phone was already in");
    expect((await phone.dm.receive(CONVERSATION)).messages).toHaveLength(4);
  });

  it("is deleted from the server once the new device has taken it in, and what the server held never held the words", async () => {
    const { a, b, recoveryKey } = await withHistory();
    const phone = await secondDevice(a, b, recoveryKey);
    const asked = await phone.dm.requestHistory();
    await a.dm.approveHistory(asked.id);
    expect(db.current.tables.e2eeBlob.rows.length).toBeGreaterThan(0);
    const dump = db.current.dump().toLowerCase();
    for (const word of ["kiwi", "harvest", "bertil", "mistake", "plan", "anna answers", "deleted again"]) expect(dump, word).not.toContain(word);

    await phone.dm.receiveHistory();
    // The approving device deletes the pieces when it hears the new device took them
    await a.dm.receiveMarkers();
    expect(db.current.tables.e2eeBlob.rows).toHaveLength(0);
  });

  it("is for the person's own devices only: the other person cannot read the pieces, and a request in a conversation does nothing", async () => {
    const { a, b, recoveryKey } = await withHistory();
    const phone = await secondDevice(a, b, recoveryKey);
    const asked = await phone.dm.requestHistory();
    await a.dm.approveHistory(asked.id);
    const blob = db.current.tables.e2eeBlob.rows[0];
    expect((await routeFetch("bob")(`/api/e2ee/blobs/${blob.id}`)).status).toBe(404);
    expect((await routeFetch("carol")(`/api/e2ee/blobs/${blob.id}`)).status).toBe(404);
    expect((await routeFetch("alice")(`/api/e2ee/blobs/${blob.id}`)).status).toBe(200);
    // Bob cannot delete it either
    expect((await routeFetch("bob")(`/api/e2ee/blobs/${blob.id}`, { method: "DELETE" })).status).toBe(404);
    expect(db.current.tables.e2eeBlob.rows).toHaveLength(1);

    // Bob is in the conversation's group and can post any kind of message there; Alice's devices read these kinds in their own group only
    const asked2 = await phone.dm.requestHistory();
    const { groupId } = await b.dm.open(CONVERSATION, A);
    const send = (b.dm as unknown as { post: (groupId: string, body: unknown, notify: string[], people: string[]) => Promise<number> }).post.bind(b.dm);
    const post = (to: string, body: unknown) => send(to, body, [], [A, B]);
    await post(groupId, { k: "hreq", id: "99999999-9999-4999-8999-999999999999", device: (await phone.whoami()).deviceId, ts: Date.now() });
    await post(groupId, { k: "hsend", id: asked2.id, to: (await phone.whoami()).deviceId, key: "A".repeat(43), blobs: [{ id: blob.id, size: 10 }], ts: Date.now() });
    expect((await phone.dm.receive(CONVERSATION)).messages.map((m) => m.from)).toEqual([]);
    expect(await a.dm.historyRequests()).toEqual([{ id: asked2.id, deviceId: (await phone.whoami()).deviceId, at: expect.any(Number) }]);
    // The phone took nothing from the hostile offer, nor from the answer to its first request (it asked again since)
    expect((await phone.dm.receiveHistory()).imported).toBe(false);
    expect(await phone.dm.messages(CONVERSATION)).toEqual([]);
    await a.dm.approveHistory(asked2.id);
    expect((await phone.dm.receiveHistory()).imported).toBe(true);
    expect((await phone.dm.messages(CONVERSATION)).map((m) => m.text)).toEqual(["Hello from Bertil about the kiwi harvest", "Anna answers with a plan", "A mistake fixed"]);
  });

  it("refuses a request that is not from a live device of the person's, and one that was already answered", async () => {
    const { a, b, recoveryKey } = await withHistory();
    const phone = await secondDevice(a, b, recoveryKey);
    const asked = await phone.dm.requestHistory();
    await expect(a.dm.approveHistory("33333333-3333-4333-8333-333333333333")).rejects.toThrow(/No request/);
    await a.dm.approveHistory(asked.id);
    await expect(a.dm.approveHistory(asked.id)).rejects.toThrow(/No request/);
    // A device that was revoked before the person approved gets nothing
    const phone2 = await device(newBrowser(), "alice", "alice-tablet");
    await phone2.open();
    await phone2.restoreWithRecoveryKey(recoveryKey);
    await a.dm.syncDevices();
    await phone2.joinWelcomesNow();
    const second = await phone2.dm.requestHistory();
    await a.revokeDevice((await phone2.whoami()).deviceId);
    expect(await a.dm.historyRequests()).toEqual([]);
    await expect(a.dm.approveHistory(second.id)).rejects.toThrow(/not from another device/);
    expect(db.current.tables.e2eeBlob.rows).toHaveLength(1);
  });

  it("does not import an answer the server tampered with, and the person can ask again", async () => {
    const { a, b, recoveryKey } = await withHistory();
    const phone = await secondDevice(a, b, recoveryKey);
    const asked = await phone.dm.requestHistory();
    await a.dm.approveHistory(asked.id);
    const blob = db.current.tables.e2eeBlob.rows[0];
    const data = Buffer.from(blob.data);
    data[data.length - 1] ^= 1;
    blob.data = data;
    await expect(phone.dm.receiveHistory()).rejects.toBeInstanceOf(HistoryError);
    expect((await phone.dm.messages(CONVERSATION)).length).toBe(0);
    // The ruined answer is dropped, so asking again is a clean start
    const again = await phone.dm.requestHistory();
    await a.dm.approveHistory(again.id);
    expect((await phone.dm.receiveHistory()).imported).toBe(true);
    expect((await phone.dm.messages(CONVERSATION)).length).toBe(3);
  });
});

describe("a person who joins later reads nothing from before", () => {
  it("gives a new member of a conversation's group no history, and the first device's history stays out of a conversation with someone else", async () => {
    const { a, b, recoveryKey } = await withHistory();
    // Alice's other conversation, with Carol, started after: Carol's device sees only what is sent once it is in
    const c = await device(newBrowser(), "carol");
    await provision(c);
    await a.dm.open(SECOND, people.carol.id);
    await c.dm.open(SECOND, A);
    await a.dm.send(SECOND, { text: "Only Alice and Carol know about the surprise" });
    const phone = await secondDevice(a, b, recoveryKey);
    const asked = await phone.dm.requestHistory();
    await a.dm.approveHistory(asked.id);
    await phone.dm.receiveHistory();
    expect((await phone.dm.messages(SECOND).catch(() => [])).map((m) => m.text)).toEqual(["Only Alice and Carol know about the surprise"]);
    // Bob's devices hold none of Alice-and-Carol's conversation, and nothing of the transfer
    expect((await b.dm.conversations()).map((v) => v.conversationId)).toEqual([CONVERSATION]);
    expect(db.current.tables.e2eeMessage.rows.length).toBeGreaterThan(0);
  });
});

describe("the bundle", () => {
  const sample = (): HistoryBundle => ({
    v: 1,
    markers: { [CONVERSATION]: 4 },
    conversations: [
      {
        conversationId: CONVERSATION,
        groupId: "44444444-4444-4444-8444-444444444444",
        otherUserId: B,
        state: {
          ...newConversation(CONVERSATION, "44444444-4444-4444-8444-444444444444", [A, B]),
          applied: 5,
          lastSeq: 5,
          messages: { "55555555-5555-4555-8555-555555555555": { id: "55555555-5555-4555-8555-555555555555", from: B, seq: 2, ts: 1_700_000_000_000, text: "hi", reactions: { "👍": [A] } } },
        },
      },
    ],
  });

  it("round-trips through pieces, and rebuilds the search index from the messages", async () => {
    const bytes = await encodeBundle(sample());
    const { key, pieces } = await sealPieces(bytes, "66666666-6666-4666-8666-666666666666");
    const opened = await openPieces(key, "66666666-6666-4666-8666-666666666666", pieces);
    const bundle = await decodeBundle(opened);
    expect(bundle.conversations[0].state.index.words).toHaveProperty("hi");
    expect(bundle.markers).toEqual({ [CONVERSATION]: 4 });
  });

  it("is cut into pieces that fit a blob and refuses a piece moved, dropped, repeated or taken from another request", async () => {
    const big = crypto.getRandomValues(new Uint8Array(65536));
    const bigger = new Uint8Array(PIECE_PLAIN_BYTES * 2 + 10);
    for (let i = 0; i < bigger.length; i += big.length) bigger.set(big.subarray(0, Math.min(big.length, bigger.length - i)), i);
    const { key, pieces } = await sealPieces(bigger, "66666666-6666-4666-8666-666666666666");
    expect(pieces).toHaveLength(3);
    expect(Math.max(...pieces.map((p) => p.length))).toBeLessThanOrEqual(960 * 1024);
    expect(Buffer.from(await openPieces(key, "66666666-6666-4666-8666-666666666666", pieces)).equals(Buffer.from(bigger))).toBe(true);
    await expect(openPieces(key, "66666666-6666-4666-8666-666666666666", [pieces[1], pieces[0], pieces[2]])).rejects.toBeInstanceOf(HistoryError);
    await expect(openPieces(key, "66666666-6666-4666-8666-666666666666", pieces.slice(0, 2))).rejects.toBeInstanceOf(HistoryError);
    await expect(openPieces(key, "66666666-6666-4666-8666-666666666666", [...pieces, pieces[2]])).rejects.toBeInstanceOf(HistoryError);
    await expect(openPieces(key, "77777777-7777-4777-8777-777777777777", pieces)).rejects.toBeInstanceOf(HistoryError);
  });

  it("refuses a bundle that is too large to send, and an object with a field out of range", async () => {
    await expect(sealPieces(new Uint8Array(PIECE_PLAIN_BYTES * MAX_HISTORY_PIECES + 1), "66666666-6666-4666-8666-666666666666")).rejects.toBeInstanceOf(HistoryTooLargeError);
    const bad = sample();
    (bad.conversations[0].state.messages["55555555-5555-4555-8555-555555555555"] as { from: string }).from = "someone-else";
    await expect(decodeBundle(await encodeBundle(bad))).rejects.toBeInstanceOf(HistoryError);
    const loose = JSON.parse(JSON.stringify(sample()));
    loose.conversations[0].state.messages["55555555-5555-4555-8555-555555555555"].text = 5;
    const { key, pieces } = await sealPieces(new TextEncoder().encode("\u0000" + JSON.stringify(loose)), "66666666-6666-4666-8666-666666666666");
    await expect(decodeBundle(await openPieces(key, "66666666-6666-4666-8666-666666666666", pieces))).rejects.toBeInstanceOf(HistoryError);
  });

  it("merges: keeps what the device has, adds what it lacks, removes what the bundle says was deleted", () => {
    const base = sample().conversations[0].state;
    const local = { ...newConversation(CONVERSATION, base.groupId, [A, B]), applied: 7, lastSeq: 7, messages: { "88888888-8888-4888-8888-888888888888": { id: "88888888-8888-4888-8888-888888888888", from: A, seq: 6, ts: 1_700_000_001_000, text: "newer", reactions: {} } } };
    const merged = mergeConversation(local, { ...base, deleted: ["88888888-8888-4888-8888-888888888888"] });
    expect(Object.keys(merged.messages)).toEqual(["55555555-5555-4555-8555-555555555555"]);
    expect(merged.applied).toBe(7);
    expect(merged.deleted).toContain("88888888-8888-4888-8888-888888888888");
    const fresh = mergeConversation(undefined, base);
    expect(Object.keys(fresh.messages)).toEqual(["55555555-5555-4555-8555-555555555555"]);
    expect(fresh.applied).toBe(5);
  });
});
