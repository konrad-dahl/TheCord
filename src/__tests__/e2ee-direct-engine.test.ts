// @vitest-environment node
// Direct messages end to end, on the real wasm engine and the real /api/e2ee routes (the in-memory database, only the session
// faked): a conversation is made and joined by two people, a message, a reply, an edit, a delete, reactions, a file and a read marker
// travel as signed ciphertext, a hostile member gets nothing a plain member would not, unread comes from the server's numbers, search
// and export run on the device, and a second device is added and syncs. The server's database is dumped to show it holds no text.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session } from "./e2ee-helpers";
import { bytes, loadModule, newBrowser, provision, type Browser } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { pushService, vapidEnv } from "./e2ee-push-fakes";
import { pushesSettled } from "@/lib/e2ee-server/push";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { Vault } from "@/lib/e2ee/vault";
import type { FileTransport } from "@/lib/e2ee/dm";
import { encodeBody, sealEnvelope, signedBytes } from "@/lib/e2ee/dm-protocol";
import { FileIntegrityError } from "@/lib/e2ee/files";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { MAX_DATABASE_BYTES } from "@/lib/e2ee-server/limits";
import { resetStorageRoom } from "@/lib/e2ee-server/storage";
import { STORAGE_FULL } from "@/lib/storage-words";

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

/** The ciphertext store of the attachment routes, in memory; `damage` changes what is stored. */
class MemoryFiles implements FileTransport {
  stored = new Map<string, Uint8Array>();
  sentIds: string[] = [];
  removed: string[] = [];
  async upload(_conversationId: string, ciphertext: Uint8Array) {
    const id = randomUUID();
    this.stored.set(id, ciphertext.slice());
    return id;
  }
  async download(id: string) {
    const found = this.stored.get(id);
    if (!found) throw new Error("no such file");
    return found.slice();
  }
  async sent(id: string) {
    this.sentIds.push(id);
  }
  async remove(id: string) {
    this.removed.push(id);
    this.stored.delete(id);
  }
}

let aliceBrowser: Browser;
let bobBrowser: Browser;
let files: MemoryFiles;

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
  aliceBrowser = newBrowser();
  bobBrowser = newBrowser();
  files = new MemoryFiles();
});
afterEach(() => vi.unstubAllEnvs());

/** A device: openTab builds the engine without the file transport, which the direct messages need, so the tests build it with one. */
async function device(browser: Browser, who: "alice" | "bob" | "carol", profile: string = who): Promise<E2eeEngine> {
  return Engine.create({
    enabled: true,
    profile,
    Mls: await loadModule(),
    store: browser.store,
    vault: new Vault(browser.keys),
    locks: browser.locks,
    api: new E2eeApi(routeFetch(who)),
    files,
  });
}

async function pair() {
  const a = await device(aliceBrowser, "alice");
  const b = await device(bobBrowser, "bob");
  const first = await provision(a);
  await provision(b);
  await a.dm.open(CONVERSATION, B);
  const joined = await b.dm.open(CONVERSATION, A);
  return { a, b, recoveryKey: first.recoveryKey!, joined };
}

describe("the time of a message", () => {
  it("is the server's, on the sender's device and on the other person's", async () => {
    const { a, b } = await pair();
    const stored = new Date("2026-01-02T03:04:05.000Z");
    const create = db.current.tables.e2eeMessage.create;
    db.current.tables.e2eeMessage.create = (query) => create({ data: { ...query.data, createdAt: stored } });
    const sent = await a.dm.send(CONVERSATION, { text: "what time is it" });
    expect(sent.at).toBe(stored.getTime());
    const received = await b.dm.receive(CONVERSATION);
    expect(received.messages.map((m) => m.at)).toEqual([stored.getTime()]);
  });
});

describe("a database with no room left", () => {
  const databaseIs = (size: number) => {
    db.current.size.bytes = size;
    resetStorageRoom();
  };
  afterEach(() => databaseIs(0));

  it("lets a conversation be opened and read while a further device waits for room, and says the server's words for a message", async () => {
    const { a, b, recoveryKey } = await pair();
    await b.dm.send(CONVERSATION, { text: "from before" });
    const second = await device(newBrowser(), "alice", "alice-2");
    await second.open();
    await second.restoreWithRecoveryKey(recoveryKey);
    databaseIs(MAX_DATABASE_BYTES);
    expect((await a.dm.syncDevices()).added).toEqual([]);
    expect(await a.dm.open(CONVERSATION, B)).toMatchObject({ joined: true });
    expect((await a.dm.receive(CONVERSATION)).messages.map((m) => m.text)).toEqual(["from before"]);
    await expect(a.dm.send(CONVERSATION, { text: "no room" })).rejects.toMatchObject({ name: "PostRefusedError", message: STORAGE_FULL });
    expect((await a.dm.messages(CONVERSATION)).map((m) => m.text)).toEqual(["from before"]);

    databaseIs(0);
    expect((await a.dm.syncDevices()).added.length).toBeGreaterThan(0);
    await a.dm.send(CONVERSATION, { text: "again" });
    expect((await b.dm.receive(CONVERSATION)).messages.map((m) => m.text)).toEqual(["from before", "again"]);
  });

  it("does not open a new conversation the other person could not be added to", async () => {
    const a = await device(aliceBrowser, "alice");
    const b = await device(bobBrowser, "bob");
    await provision(a);
    await provision(b);
    databaseIs(MAX_DATABASE_BYTES);
    await expect(a.dm.open(CONVERSATION, B)).rejects.toMatchObject({ status: 507 });
    await expect(a.dm.open(CONVERSATION, B)).rejects.toMatchObject({ status: 507 });
    databaseIs(0);
    expect(await a.dm.open(CONVERSATION, B)).toMatchObject({ joined: true });
    expect(await b.dm.open(CONVERSATION, A)).toMatchObject({ joined: true });
  });
});

describe("opening a conversation", () => {
  it("makes a group, binds it, adds the other person, and the other person joins it from the welcome", async () => {
    const { a, joined } = await pair();
    expect(joined.joined).toBe(true);
    const mine = await a.dm.conversations();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ conversationId: CONVERSATION, otherUserId: B, joined: true, lastSeq: 0, unread: { total: 0 } });
    expect(db.current.tables.e2eeDirect.rows).toHaveLength(1);
  });

  it("is the same conversation when both open it at once: the server keeps the first bind and the loser joins it", async () => {
    const a = await device(aliceBrowser, "alice");
    const b = await device(bobBrowser, "bob");
    await provision(a);
    await provision(b);
    await Promise.all([a.dm.open(CONVERSATION, B), b.dm.open(CONVERSATION, A)]);
    // Whoever lost is added by the one who won, on the next look
    await a.dm.syncDevices();
    await b.dm.syncDevices();
    const settled = await Promise.all([a.dm.open(CONVERSATION, B), b.dm.open(CONVERSATION, A)]);
    expect(settled.map((s) => s.joined)).toEqual([true, true]);
    expect(settled[0].groupId).toBe(settled[1].groupId);
    await a.dm.send(CONVERSATION, { text: "hello" });
    expect((await b.dm.receive(CONVERSATION)).messages.map((m) => m.text)).toEqual(["hello"]);
  });
});

describe("the group of a person's own devices", () => {
  it("is made once, however many things ask for it at the same moment", async () => {
    const a = await device(aliceBrowser, "alice");
    const { deviceId } = await provision(a);
    await Promise.all([a.dm.receiveMarkers(), a.dm.syncDevices(), a.dm.receiveMarkers()]);
    expect(db.current.tables.e2eeGroupMember.rows.filter((m) => m.deviceId === deviceId)).toHaveLength(1);
  });
});

describe("a server that puts a third person in a conversation", () => {
  const C = people.carol.id;
  const talk = () => db.current.tables.conversation.rows[0];

  it("cannot say that it is with somebody else once this device knows who it is with", async () => {
    const { a } = await pair();
    const c = await device(newBrowser(), "carol");
    await provision(c);
    Object.assign(talk(), { userOneId: A, userTwoId: C });
    await expect(a.dm.open(CONVERSATION, C)).rejects.toMatchObject({ name: "ConversationChangedError" });
    await expect(a.dm.syncDevices()).resolves.toEqual({ added: [] });
    expect((await c.groups()).filter((g) => !g.removed && g.groupId === db.current.tables.e2eeDirect.rows[0].groupId)).toEqual([]);
  });

  it("gets nothing from a first conversation whose group it filled with a device of its own making", async () => {
    const a = await device(aliceBrowser, "alice");
    const b = await device(bobBrowser, "bob");
    const c = await device(newBrowser(), "carol");
    for (const one of [a, b, c]) await provision(one);
    // Carol's account is the operator's: her device makes the group and lets Alice in, and the server then calls it Alice's and Bob's
    const before = { ...talk() };
    Object.assign(talk(), { userOneId: A, userTwoId: C });
    const { groupId } = await c.dm.open(CONVERSATION, A);
    Object.assign(talk(), before);
    // Bob is not in it, so it is not their conversation. The server keeps to it, and Alice's device waits
    expect(await a.dm.open(CONVERSATION, B)).toEqual({ groupId, joined: false });
    await expect(a.dm.send(CONVERSATION, { text: "for Bob alone" })).rejects.toMatchObject({ name: "DirectMessageError" });
    expect(db.current.tables.e2eeMessage.rows).toEqual([]);
    // and nothing of it goes out later
    await a.dm.receive(CONVERSATION).catch(() => undefined);
    await a.receive(groupId);
    expect(db.current.tables.e2eeMessage.rows).toEqual([]);
    // Nor is Bob let into it, where the operator's device would read what the two write
    expect((await a.groups()).find((g) => g.groupId === groupId)!.devices).not.toContain((await b.whoami()).deviceId);
  });
});

describe("a closed browser", () => {
  it("is told of a new message by Web Push, and of an edit, a reaction, a delete or a read marker by none", async () => {
    for (const [key, value] of Object.entries(vapidEnv())) vi.stubEnv(key, value);
    const service = pushService();
    try {
      const { a, b } = await pair();
      const bobs = service.subscribe(db.current, B);
      service.subscribe(db.current, A);
      const sent = await a.dm.send(CONVERSATION, { text: "the code is 4711" });
      await pushesSettled();
      expect(service.posted.map((p) => p.url)).toEqual([bobs]);

      await a.dm.edit(CONVERSATION, sent.id, "the code is 4712");
      await b.dm.receive(CONVERSATION);
      await b.dm.react(CONVERSATION, sent.id, "👍");
      await b.dm.markRead(CONVERSATION);
      await a.dm.remove(CONVERSATION, sent.id);
      await pushesSettled();
      expect(service.posted).toHaveLength(1);
      // a reply from the other side is a new message and reaches Alice's browser, not Bob's
      await b.dm.send(CONVERSATION, { text: "thanks" });
      await pushesSettled();
      expect(service.posted).toHaveLength(2);
      expect(service.posted[1].url).not.toBe(bobs);
    } finally {
      service.stop();
    }
  });
});

describe("a conversation", () => {
  it("carries a message, a reply, an edit, reactions and a delete, each signed, and both sides agree on what is left", async () => {
    const { a, b } = await pair();
    const first = await a.dm.send(CONVERSATION, { text: "Are we meeting at the pier at nine?" });
    expect(first).toMatchObject({ mine: true, text: "Are we meeting at the pier at nine?", edited: false });
    let seen = await b.dm.receive(CONVERSATION);
    expect(seen.messages.map((m) => m.text)).toEqual(["Are we meeting at the pier at nine?"]);
    expect(seen.messages[0]).toMatchObject({ mine: false, from: A });

    const reply = await b.dm.send(CONVERSATION, { text: "Yes, bring the keys", replyTo: first.id });
    expect(reply.replyTo).toEqual({ id: first.id, excerpt: "Are we meeting at the pier at nine?" });
    await b.dm.react(CONVERSATION, first.id, "👍");
    await a.dm.edit(CONVERSATION, first.id, "Are we meeting at the pier at ten?");
    seen = await b.dm.receive(CONVERSATION);
    expect(seen.messages.find((m) => m.id === first.id)).toMatchObject({ text: "Are we meeting at the pier at ten?", edited: true, reactions: [{ emoji: "👍", count: 1, mine: true }] });
    const atAlice = await a.dm.receive(CONVERSATION);
    expect(atAlice.messages.map((m) => m.text)).toEqual(["Are we meeting at the pier at ten?", "Yes, bring the keys"]);
    expect(atAlice.messages[0].reactions).toEqual([{ emoji: "👍", count: 1, mine: false }]);
    expect(atAlice.messages[1].replyTo?.id).toBe(first.id);

    await b.dm.react(CONVERSATION, first.id, "👍", false);
    await a.dm.remove(CONVERSATION, first.id);
    expect((await b.dm.receive(CONVERSATION)).messages.map((m) => m.text)).toEqual(["Yes, bring the keys"]);
    expect((await a.dm.messages(CONVERSATION)).map((m) => m.text)).toEqual(["Yes, bring the keys"]);
  });

  it("keeps a message another tab takes in while this one is still reading the message before it", async () => {
    const { a, b, joined } = await pair();
    const other = await device(bobBrowser, "bob");
    await a.dm.send(CONVERSATION, { text: "first of two" });
    const check = b.checkAttestations.bind(b);
    vi.spyOn(b, "checkAttestations").mockImplementationOnce(async (...args) => {
      await a.dm.send(CONVERSATION, { text: "second of two" });
      await other.receive(joined.groupId);
      return check(...args);
    });
    await b.dm.receive(CONVERSATION);
    expect((await other.dm.receive(CONVERSATION)).messages.map((m) => m.text)).toEqual(["first of two", "second of two"]);
  });

  it("sends a number and the group to both people's streams when a message is stored, and nothing of its content", async () => {
    const { a } = await pair();
    const heard: DirectEvent[] = [];
    const stop = subscribeUser(B, (e) => heard.push(e));
    await a.dm.send(CONVERSATION, { text: "a secret" });
    stop();
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ type: "e2ee.message", seq: 1 });
    expect(JSON.stringify(heard)).not.toContain("secret");
  });

  it("leaves no plaintext in the database: not the text, the reply, the reaction, the file name or the edit", async () => {
    const { a, b } = await pair();
    const png = new Uint8Array(1000).fill(7);
    const ref = await a.dm.attach(CONVERSATION, "holiday-photo.png", "image/png", png);
    const m = await a.dm.send(CONVERSATION, { text: "the quick brown fox jumps", files: [ref] });
    await b.dm.receive(CONVERSATION);
    await b.dm.send(CONVERSATION, { text: "lazy dogs everywhere", replyTo: m.id });
    await b.dm.react(CONVERSATION, m.id, "🎉");
    await a.dm.edit(CONVERSATION, m.id, "the slow green turtle walks");
    const dump = db.current.dump();
    for (const word of ["quick", "brown", "fox", "lazy", "dogs", "slow", "turtle", "holiday", "photo", "png", "🎉", "image"]) expect(dump.toLowerCase(), word).not.toContain(word);
    // And not in what the files store holds either
    expect(Buffer.from([...files.stored.values()][0]).toString("latin1")).not.toContain("holiday");
  });

  it("refuses to send what a receiver would not take: too long, empty, or a reply to nothing", async () => {
    const { a } = await pair();
    await expect(a.dm.send(CONVERSATION, { text: "x".repeat(2001) })).rejects.toThrow(/too long/);
    await expect(a.dm.send(CONVERSATION, { text: "   " })).rejects.toThrow(/nothing/);
    await expect(a.dm.send(CONVERSATION, { text: "hi", replyTo: randomUUID() })).rejects.toThrow(/not in this conversation/);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);
  });

  it("lets only the author edit or delete, on the sender's side and the receiver's", async () => {
    const { a, b } = await pair();
    const m = await a.dm.send(CONVERSATION, { text: "mine" });
    await b.dm.receive(CONVERSATION);
    await expect(b.dm.edit(CONVERSATION, m.id, "forged")).rejects.toThrow(/Only the sender/);
    await expect(b.dm.remove(CONVERSATION, m.id)).rejects.toThrow(/Only the sender/);
  });
});

describe("a contact whose key changed", () => {
  /** Bob loses everything and starts over on a fresh browser: the key log is valid and names a new identity. */
  async function bobStartsOver() {
    bobBrowser = newBrowser();
    const fresh = await device(bobBrowser, "bob");
    await provision(fresh).catch(async () => {
      // A fresh browser of a person who has an identity answers "enrol": starting over is the way out
      await fresh.beginSetup();
      await fresh.completeSetup({ acknowledged: true });
    });
    return fresh;
  }

  it("is refused a message, an edit, a delete and a reaction until the person accepts the new key, and nothing is stored meanwhile", async () => {
    const { a } = await pair();
    const first = await a.dm.send(CONVERSATION, { text: "before the change" });
    await bobStartsOver();
    const stored = db.current.tables.e2eeMessage.rows.length;
    await expect(a.dm.send(CONVERSATION, { text: "after the change" })).rejects.toMatchObject({ name: "KeyChangedError" });
    await expect(a.dm.edit(CONVERSATION, first.id, "edited after the change")).rejects.toMatchObject({ name: "KeyChangedError" });
    await expect(a.dm.react(CONVERSATION, first.id, "👍")).rejects.toMatchObject({ name: "KeyChangedError" });
    await expect(a.dm.remove(CONVERSATION, first.id)).rejects.toMatchObject({ name: "KeyChangedError" });
    // Opening the conversation adds nobody for the new key either
    await expect(a.dm.open(CONVERSATION, B)).rejects.toMatchObject({ name: "KeyChangedError" });
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(stored);
    expect(db.current.dump()).not.toContain("after the change");
    expect((await a.dm.messages(CONVERSATION)).map((m) => m.text)).toEqual(["before the change"]);
  });

  it("goes on once the new key is accepted: the old key's device is taken out of the group and the new device reads from then on", async () => {
    const { a } = await pair();
    await a.dm.send(CONVERSATION, { text: "before the change" });
    const fresh = await bobStartsOver();
    await expect(a.dm.send(CONVERSATION, { text: "blocked" })).rejects.toMatchObject({ name: "KeyChangedError" });

    await a.acceptKeyChange(B, (await a.contact(B)).identityKey);
    await a.dm.open(CONVERSATION, B);
    await a.dm.send(CONVERSATION, { text: "after accepting" });
    await fresh.dm.open(CONVERSATION, A);
    const seen = await fresh.dm.receive(CONVERSATION);
    expect(seen.messages.map((m) => m.text)).toEqual(["after accepting"]);
    expect(db.current.dump()).not.toContain("blocked");
  });
});

describe("a hostile member", () => {
  /** Sends the bytes of a body as `who`, signed by `signer` (which need not be `who`): what a client that skipped the checks above could send. */
  async function forge(sender: E2eeEngine, groupId: string, claimedUserId: string, body: Parameters<typeof encodeBody>[0], signer: E2eeEngine = sender) {
    const content = encodeBody(body);
    const { signature } = await signer.attest(groupId, content);
    await sender.send(groupId, sealEnvelope(claimedUserId, content, signature));
  }
  const groupOf = async (e: E2eeEngine) => (await e.dm.conversations())[0].groupId;

  it("cannot edit or delete another person's message, even with a valid signature of their own", async () => {
    const { a, b } = await pair();
    const m = await a.dm.send(CONVERSATION, { text: "original" });
    await b.dm.receive(CONVERSATION);
    const group = await groupOf(b);
    await forge(b, group, B, { k: "edit", id: m.id, ts: 1, text: "rewritten by Bob" });
    await forge(b, group, B, { k: "del", id: m.id, ts: 2 });
    const seen = await a.dm.receive(CONVERSATION);
    expect(seen.messages.map((x) => x.text)).toEqual(["original"]);
    expect((await b.dm.receive(CONVERSATION)).messages.map((x) => x.text)).toEqual(["original"]);
  });

  it("cannot pass a message off as the other person's: a signature that is not theirs is dropped", async () => {
    const { a, b } = await pair();
    const group = await groupOf(b);
    await forge(b, group, A, { k: "msg", id: randomUUID(), ts: 5, text: "Alice says: send me money" });
    await forge(b, group, B, { k: "msg", id: randomUUID(), ts: 6, text: "an honest message" });
    const seen = await a.dm.receive(CONVERSATION);
    expect(seen.messages.map((x) => x.text)).toEqual(["an honest message"]);
    expect(seen.rejected).toBe(1);
  });

  it("cannot move a signed message of the other person's from another group into this one", async () => {
    const { a, b } = await pair();
    const group = await groupOf(a);
    const content = encodeBody({ k: "msg", id: randomUUID(), ts: 9, text: "signed for a different group" });
    // Alice's signature, made for some other group id
    const other = await a.attest(randomUUID(), content);
    await b.send(group, sealEnvelope(A, content, other.signature));
    expect((await a.dm.receive(CONVERSATION)).messages).toEqual([]);
    expect(signedBytes("g", content)).not.toEqual(signedBytes("h", content));
  });

  it("is dropped when it sends garbage: a body that is not JSON, an unknown kind, an oversized reaction, a markup name", async () => {
    const { a, b } = await pair();
    const group = await groupOf(b);
    const send = async (content: Uint8Array) => {
      const { signature, userId } = await b.attest(group, content);
      await b.send(group, sealEnvelope(userId, content, signature));
    };
    await send(bytes("not json"));
    await send(bytes(JSON.stringify({ k: "wipe", id: randomUUID() })));
    await b.send(group, bytes("not even an envelope"));
    const ok = await b.dm.send(CONVERSATION, { text: "fine" });
    const seen = await a.dm.receive(CONVERSATION);
    expect(seen.messages.map((x) => x.id)).toEqual([ok.id]);
    expect(seen.rejected).toBe(3);
    // The one real message has its fields cleaned by the receiver, whatever the sender's client did
    await send(bytes(JSON.stringify({ k: "msg", id: randomUUID(), ts: 3, text: "a" + String.fromCharCode(0x202e) + "b" + String.fromCharCode(7) + "c", files: [{ id: randomUUID(), name: "../../etc/passwd", type: "text/<script>", size: 3, key: "A".repeat(43) }] })));
    const after = await a.dm.receive(CONVERSATION);
    const last = after.messages[after.messages.length - 1];
    expect(last.text).toBe("abc");
    expect(last.files[0]).toMatchObject({ name: "passwd", type: "application/octet-stream" });
  });
});

describe("files", () => {
  it("are encrypted before they leave, named in the message and opened by the other person", async () => {
    const { a, b } = await pair();
    const data = new Uint8Array(150_000).map((_, i) => i % 251);
    const ref = await a.dm.attach(CONVERSATION, "notes.bin", "application/octet-stream", data);
    const [stored] = [...files.stored.values()];
    expect(stored.length).toBe(16 + 3 * (65536 + 16));
    expect(Buffer.from(stored).includes(Buffer.from(data.subarray(0, 64)))).toBe(false);
    const m = await a.dm.send(CONVERSATION, { text: "", files: [ref] });
    expect(files.sentIds).toEqual([ref.id]);
    const seen = await b.dm.receive(CONVERSATION);
    expect(seen.messages[0].files).toEqual([{ index: 0, name: "notes.bin", type: "application/octet-stream", size: 150_000 }]);
    const got = await b.dm.download(CONVERSATION, m.id, 0);
    expect(got.name).toBe("notes.bin");
    expect(got.data).toEqual(data);
  });

  it("are refused when a bit of the stored bytes was flipped, and when the file was swapped for another", async () => {
    const { a, b } = await pair();
    const ref = await a.dm.attach(CONVERSATION, "a.txt", "text/plain", bytes("hello file"));
    const m = await a.dm.send(CONVERSATION, { text: "", files: [ref] });
    await b.dm.receive(CONVERSATION);
    const real = files.stored.get(ref.id)!.slice();
    const flipped = real.slice();
    flipped[5000] ^= 1;
    files.stored.set(ref.id, flipped);
    await expect(b.dm.download(CONVERSATION, m.id, 0)).rejects.toBeInstanceOf(FileIntegrityError);
    files.stored.set(ref.id, real);
    expect((await b.dm.download(CONVERSATION, m.id, 0)).data).toEqual(bytes("hello file"));
    // Another file's ciphertext under this one's id
    const other = await a.dm.attach(CONVERSATION, "b.txt", "text/plain", bytes("another"));
    files.stored.set(ref.id, files.stored.get(other.id)!);
    await expect(b.dm.download(CONVERSATION, m.id, 0)).rejects.toBeInstanceOf(FileIntegrityError);
  });

  it("are removed from the store when the message is deleted", async () => {
    const { a } = await pair();
    const ref = await a.dm.attach(CONVERSATION, "a.txt", "text/plain", bytes("x"));
    const m = await a.dm.send(CONVERSATION, { text: "see file", files: [ref] });
    await a.dm.remove(CONVERSATION, m.id);
    expect(files.removed).toEqual([ref.id]);
    expect(files.stored.size).toBe(0);
  });
});

describe("unread, read markers and the person's own devices", () => {
  it("counts from the server's numbers before anything is opened, then exactly, and falls to nothing once read", async () => {
    const { a, b } = await pair();
    await a.dm.send(CONVERSATION, { text: "one" });
    await a.dm.send(CONVERSATION, { text: "two" });
    const before = (await b.dm.conversations())[0];
    expect(before.lastSeq).toBe(2);
    expect(before.unread).toEqual({ exact: 0, pending: 2, total: 2 });
    expect(before.last).toBeNull();
    await b.dm.receive(CONVERSATION);
    const opened = (await b.dm.conversations())[0];
    expect(opened.unread).toEqual({ exact: 2, pending: 0, total: 2 });
    expect(opened.last?.text).toBe("two");
    await b.dm.markRead(CONVERSATION);
    expect((await b.dm.conversations())[0].unread.total).toBe(0);
    // The sender's own messages are never unread, whatever the server's numbers say
    expect((await a.dm.conversations())[0].unread.total).toBe(0);
  });

  it("keeps the read marker in the person's own group, so a second device shows what the first has read", async () => {
    const { b } = await pair();
    const a = await device(aliceBrowser, "alice");
    await b.dm.send(CONVERSATION, { text: "from Bob" });
    await a.dm.receive(CONVERSATION);
    await a.dm.markRead(CONVERSATION);
    expect(await a.dm.markers()).toEqual({ [CONVERSATION]: 1 });
    // The group of Alice's own devices holds a ciphertext and the server says which group it is
    const self = await routeFetch("alice")("/api/e2ee/self-group");
    const { groupId } = (await self.json()) as { groupId: string };
    expect(groupId).toBeTruthy();
    expect(db.current.tables.e2eeMessage.rows.filter((r) => r.groupId === groupId)).toHaveLength(1);
  });

  it("keeps a marker whose send was cut off and sends it at the next read of the own group", async () => {
    const { b } = await pair();
    const a = await device(aliceBrowser, "alice");
    await b.dm.send(CONVERSATION, { text: "from Bob" });
    await a.dm.receive(CONVERSATION);
    // The page is left after the marker is kept and before the message to the person's own group goes out
    const post = vi.spyOn(a.dm as unknown as { post: () => Promise<number> }, "post").mockRejectedValueOnce(new Error("page left"));
    await a.dm.markRead(CONVERSATION);
    post.mockRestore();
    expect(await a.dm.markers()).toEqual({ [CONVERSATION]: 1 });
    const { groupId } = (await (await routeFetch("alice")("/api/e2ee/self-group")).json()) as { groupId: string };
    expect(groupId).toBeTruthy();
    const inGroup = () => db.current.tables.e2eeMessage.rows.filter((r) => r.groupId === groupId).length;
    const before = inGroup();
    await a.dm.receiveMarkers();
    expect(inGroup()).toBe(before + 1);
    // Sent once: the next read of the group adds nothing
    await a.dm.receiveMarkers();
    expect(inGroup()).toBe(before + 1);
  });

  it("enrols a second device that is added to everything, shows the markers, and receives from then on but not before", async () => {
    const { a, b, recoveryKey } = await pair();
    await b.dm.send(CONVERSATION, { text: "before the second device" });
    await a.dm.receive(CONVERSATION);
    await a.dm.markRead(CONVERSATION);

    const phoneBrowser = newBrowser();
    const phone = await device(phoneBrowser, "alice", "alice-phone");
    const first = await phone.open();
    expect(first.state).not.toBe("ready");
    await phone.restoreWithRecoveryKey(recoveryKey);

    // The first device adds it to the conversation and to the own group, and publishes its markers again
    const synced = await a.dm.syncDevices();
    expect(synced.added.length).toBeGreaterThanOrEqual(2);
    await phone.joinWelcomesNow();
    expect((await phone.dm.receiveMarkers()).markers).toEqual({ [CONVERSATION]: 1 });
    await phone.dm.open(CONVERSATION, B);
    await b.dm.syncDevices();
    await b.dm.send(CONVERSATION, { text: "after the second device" });
    const seen = await phone.dm.receive(CONVERSATION);
    expect(seen.messages.map((m) => m.text)).toEqual(["after the second device"]);
    // The first device still has both, and the phone's own list is not full of messages it can never open
    expect((await a.dm.receive(CONVERSATION)).messages.map((m) => m.text)).toEqual(["before the second device", "after the second device"]);
    expect((await phone.dm.conversations())[0].unread.total).toBe(1);
  });
});

describe("search and export on the device", () => {
  it("finds messages by their words from an index kept here, follows edits and deletes, and asks the server nothing", async () => {
    const { a, b } = await pair();
    const m = await a.dm.send(CONVERSATION, { text: "Bring the umbrella to Åre tomorrow" });
    await a.dm.send(CONVERSATION, { text: "lunch is at noon" });
    await b.dm.receive(CONVERSATION);
    const searched: string[] = [];
    const original = global.fetch;
    global.fetch = ((input: unknown) => (searched.push(String(input)), original(input as string))) as typeof fetch;
    try {
      expect((await b.dm.search("umbrella")).map((h) => h.message.text)).toEqual(["Bring the umbrella to Åre tomorrow"]);
      expect((await b.dm.search("are TOMOR")).map((h) => h.message.id)).toEqual([m.id]);
      expect(await b.dm.search("pier")).toEqual([]);
    } finally {
      global.fetch = original;
    }
    expect(searched).toEqual([]);
    await a.dm.edit(CONVERSATION, m.id, "Bring the raincoat");
    await b.dm.receive(CONVERSATION);
    expect(await b.dm.search("umbrella")).toEqual([]);
    expect((await b.dm.search("raincoat")).map((h) => h.message.id)).toEqual([m.id]);
    await a.dm.remove(CONVERSATION, m.id);
    await b.dm.receive(CONVERSATION);
    expect(await b.dm.search("raincoat")).toEqual([]);
    expect((await b.dm.search("lunch", { conversationId: CONVERSATION })).length).toBe(1);
  });

  it("exports the conversations readable, with no key in them, and says what it cannot hold", async () => {
    const { a, b } = await pair();
    const ref = await a.dm.attach(CONVERSATION, "map.png", "image/png", bytes("png"));
    const m = await a.dm.send(CONVERSATION, { text: "the map", files: [ref] });
    await b.dm.receive(CONVERSATION);
    await b.dm.react(CONVERSATION, m.id, "❤️");
    await b.dm.send(CONVERSATION, { text: "thanks", replyTo: m.id });
    await a.dm.receive(CONVERSATION);
    const doc = await a.dm.exportAll();
    expect(doc).toMatchObject({ format: "thecord-direct-messages/1", userId: A });
    expect(doc.conversations).toHaveLength(1);
    const [c] = doc.conversations;
    expect(c).toMatchObject({ conversationId: CONVERSATION, with: B });
    expect(c.messages.map((x) => x.text)).toEqual(["the map", "thanks"]);
    expect(c.messages[0]).toMatchObject({ from: A, reactions: { "❤️": [B] }, files: [{ name: "map.png", type: "image/png", size: 3 }] });
    expect(c.messages[1].replyTo).toMatchObject({ id: m.id, excerpt: "the map" });
    expect(JSON.stringify(doc)).not.toContain(ref.key);
    expect(doc.note).toMatch(/before this device joined/);
  });
});

describe("what the device keeps", () => {
  it("is sealed: the stored records hold no word of a conversation, and open only under the profile's own key", async () => {
    const { a } = await pair();
    await a.dm.send(CONVERSATION, { text: "a very private sentence" });
    const keys = ["alice#dm:index", `alice#dm:c:${CONVERSATION}`];
    for (const key of keys) {
      const sealed = await aliceBrowser.store.read(key);
      expect(sealed, key).not.toBeNull();
      const text = Buffer.from(sealed!.data).toString("latin1");
      expect(text).not.toContain("private");
      expect(text).not.toContain(CONVERSATION);
    }
    const vault = new Vault(aliceBrowser.keys);
    const sealed = (await aliceBrowser.store.read(keys[1]))!;
    expect(Buffer.from(await vault.open("alice", sealed, `dm:c:${CONVERSATION}`)).toString()).toContain("private sentence");
    // A record moved under another name does not open
    await expect(vault.open("alice", sealed, "dm:index")).rejects.toThrow();
  });

  it("survives a reload: a new engine on the same browser reads the same conversation", async () => {
    const { a } = await pair();
    await a.dm.send(CONVERSATION, { text: "still here" });
    const again = await device(aliceBrowser, "alice");
    await again.open();
    expect((await again.dm.messages(CONVERSATION)).map((m) => m.text)).toEqual(["still here"]);
  });
});
