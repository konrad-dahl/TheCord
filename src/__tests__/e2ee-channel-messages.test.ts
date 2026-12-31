// @vitest-environment node
// The messages of a server's public channels, end to end, on the real wasm engine and the real /api/e2ee routes (the in-memory
// database, only the session faked): the server's one group is made and joined, a message, an edit, a delete, a reaction and a file
// in a channel travel as signed ciphertext, search, mentions and unread come from the decrypted text on the device, a hostile
// member and a stray channel get nothing a plain member would not, a person who joins later reads nothing from before, a person
// who is removed reads nothing after, and a dump of the database holds no readable channel text.
import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { call, people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser, openApproved, approve } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { pushService, vapidEnv } from "./e2ee-push-fakes";
import { pushesSettled } from "@/lib/e2ee-server/push";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { Vault } from "@/lib/e2ee/vault";
import type { FileTransport } from "@/lib/e2ee/dm";
import { encodeBody, sealEnvelope, type Body } from "@/lib/e2ee/dm-protocol";
import { FileIntegrityError } from "@/lib/e2ee/files";
import { fromB64u, toB64u } from "@/lib/e2ee/bytes";
import { foldKeyLog, LOG_KIND, newIdentity, signLogEntry } from "@/lib/e2ee/identity";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { announceRemovals } from "@/lib/e2ee-server/removal";
import { readServerGroup } from "@/lib/server-read";
import * as groupMessages from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as groupsRoute from "@/app/api/e2ee/groups/route";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const S = "5ca1e100-0000-4000-8000-000000000001";
const GENERAL = "general-channel";
const RANDOM = "random-channel";
const A = people.alice.id;
const B = people.bob.id;
const C = people.carol.id;
const D = people.dave.id;
const MEMBERS = [A, B, C, D];

/** The ciphertext store of the attachment routes, in memory. */
class MemoryFiles implements FileTransport {
  stored = new Map<string, Uint8Array>();
  sentIds: string[] = [];
  removed: string[] = [];
  uploads: { serverId: string; channelId: string }[] = [];
  async upload(): Promise<string> {
    throw new Error("a channel file goes to its channel");
  }
  async uploadToChannel(serverId: string, channelId: string, ciphertext: Uint8Array) {
    const id = randomUUID();
    this.uploads.push({ serverId, channelId });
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

const browsers: Partial<Record<Who, Browser>> = {};
let files: MemoryFiles;

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  for (const key of Object.keys(browsers)) delete browsers[key as Who];
  db.current.tables.member.rows.push(
    { id: "m1", userId: A, serverId: S, role: "OWNER" },
    { id: "m2", userId: B, serverId: S, role: "MODERATOR" },
    { id: "m3", userId: C, serverId: S, role: "GUEST" },
    { id: "m4", userId: D, serverId: S, role: "GUEST" },
  );
  db.current.tables.channel.rows.push({ id: GENERAL, serverId: S, name: "general", isPrivate: false }, { id: RANDOM, serverId: S, name: "random", isPrivate: false });
  files = new MemoryFiles();
});
afterEach(() => vi.unstubAllEnvs());

/** A person's device on the real routes, with the file transport the channel messages need. */
async function device(who: Who, asked?: string[]): Promise<E2eeEngine> {
  const browser = (browsers[who] ??= newBrowser());
  const route = routeFetch(who);
  return Engine.create({ enabled: true, profile: who, Mls: await loadModule(), store: browser.store, vault: new Vault(browser.keys), locks: browser.locks, api: new E2eeApi((input, init) => (asked?.push(input), route(input, init))), files });
}

/** Alice (owner), Bob (moderator) and Carol (guest) have a device each; Dave is a member with none yet. Alice has made the group, the others joined. */
async function world() {
  const a = await device("alice");
  const b = await device("bob");
  const c = await device("carol");
  await provision(a);
  await provision(b);
  await provision(c);
  const opened = await openApproved(a, S, MEMBERS);
  const joined = [await b.channels.open(S), await c.channels.open(S)];
  return { a, b, c, opened, joined };
}

const texts = (list: { text: string }[]) => list.map((m) => m.text);

/** A body signed and sent as it is, with none of the checks the sender's own API makes: what a hostile member's device could do. */
async function raw(engine: E2eeEngine, groupId: string, body: unknown, as?: { userId: string }) {
  const bytes = encodeBody(body as Body);
  const { userId, signature } = await engine.attest(groupId, bytes);
  return engine.send(groupId, sealEnvelope(as?.userId ?? userId, bytes, signature));
}

describe("the server's group", () => {
  it("is made by an owner's device, which adds the members who have a device; the others join from their welcome", async () => {
    const { opened, joined } = await world();
    expect(opened).toMatchObject({ joined: true, made: true, skipped: [D] });
    expect(opened.groupId).toBeTruthy();
    expect(joined.map((j) => [j.joined, j.groupId])).toEqual([[true, opened.groupId], [true, opened.groupId]]);
    const rows = db.current.tables.e2eeGroup.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ serverId: S, channelId: null });
    expect(db.current.tables.e2eeGroupMember.rows.map((r) => r.userId).sort()).toEqual([A, B, C]);
  });

  it("is not made by a guest, who waits for an admin and then asks to be added", async () => {
    const a = await device("alice");
    const c = await device("carol");
    await provision(a);
    await provision(c);
    expect(await c.channels.open(S)).toEqual({ groupId: null, joined: false, made: false, skipped: [] });
    expect(db.current.tables.e2eeGroup.rows).toHaveLength(0);
    // Alice makes it without Carol in the member list she was given: Carol asks, and Alice admits her
    const made = await a.channels.open(S, { members: [A, B] });
    expect(made.made).toBe(true);
    expect(await c.channels.open(S)).toMatchObject({ groupId: made.groupId, joined: false });
    await approve(a, made.groupId!, C);
    expect(await a.channels.admit(S)).toMatchObject({ added: [expect.any(String)] });
    expect(await c.channels.open(S)).toMatchObject({ groupId: made.groupId, joined: true });
  });

  it("is one: a second admin's device that opens at the same moment joins it instead of making another", async () => {
    const a = await device("alice");
    const b = await device("bob");
    await provision(a);
    await provision(b);
    const [one, two] = await Promise.all([a.channels.open(S, { members: [A, B] }), b.channels.open(S, { members: [A, B] })]);
    expect(db.current.tables.e2eeGroup.rows).toHaveLength(1);
    expect(one.groupId).toBe(two.groupId);
    expect([one.made, two.made].filter(Boolean)).toHaveLength(1);
    // The loser asked into the winner's group, which the winner admits
    for (const [admin, other] of [[a, B], [b, A]] as const) if ((await admin.groups()).some((g) => g.groupId === one.groupId)) await approve(admin, one.groupId!, other);
    await a.channels.admit(S).catch(() => undefined);
    await b.channels.admit(S).catch(() => undefined);
    expect((await a.channels.open(S, { members: [A, B] })).joined).toBe(true);
    expect((await b.channels.open(S, { members: [A, B] })).joined).toBe(true);
  });

  it("answers 409 with the standing group to a second one made through the route", async () => {
    const { a, opened } = await world();
    const { deviceId } = await a.open();
    const again = await call(groupsRoute.POST, "alice", { method: "POST", url: "http://localhost/api/e2ee/groups", headers: { origin: "http://localhost" }, body: { deviceId, serverId: S } });
    expect(again.status).toBe(409);
    expect(again.data).toMatchObject({ groupId: opened.groupId });
  });
});

describe("a private channel, while the server's group is the only one", () => {
  const SECRET = "secret-channel";
  const READABLE = [GENERAL, RANDOM];

  it("is left out of search, unread and mentions for a person who may not read it, though the device holds the message", async () => {
    const { a, c } = await world();
    await a.channels.send(S, GENERAL, { text: `the plan is public <@${C}>` });
    // What a build without the block sends: a message of a private channel into the group every member is in
    await a.channels.send(S, SECRET, { text: `the plan is secret <@${C}>` });
    await c.channels.receive(S);

    expect(texts((await c.channels.search(S, "plan", { readable: READABLE })).map((h) => h.message))).toEqual([`the plan is public <@${C}>`]);
    expect(await c.channels.search(S, "secret", { readable: READABLE })).toEqual([]);
    expect(await c.channels.search(S, "secret", { readable: READABLE, channelId: SECRET })).toEqual([]);
    expect(Object.keys((await c.channels.unread(S, { readable: READABLE })).channels)).toEqual([GENERAL]);
    expect(texts(await c.channels.mentions(S, { readable: READABLE }))).toEqual([`the plan is public <@${C}>`]);
    // A person who reads it finds it
    expect(await c.channels.search(S, "secret", { readable: [...READABLE, SECRET] })).toHaveLength(1);
  });

  it("takes no message, edit or new reaction from the server's group, and still lets one be deleted", async () => {
    const { a, b } = await world();
    const old = (await a.channels.send(S, SECRET, { text: "written before the channel was closed" })).message!;
    await b.channels.receive(S);
    const groupId = (await a.groups())[0].groupId;

    await raw(a, groupId, { k: "msg", id: randomUUID(), ts: Date.now(), ch: SECRET, text: "planted" });
    await raw(a, groupId, { k: "edit", id: old.id, ts: Date.now(), ch: SECRET, text: "rewritten" });
    await raw(a, groupId, { k: "react", id: old.id, ts: Date.now(), ch: SECRET, emoji: "🎉", on: true });
    await raw(a, groupId, { k: "msg", id: randomUUID(), ts: Date.now(), ch: GENERAL, text: "in the open" });
    expect(await b.channels.receive(S, { closed: [SECRET] })).toMatchObject({ channels: [GENERAL], changes: 1, rejected: 3 });
    const held = await b.channels.messages(S, SECRET);
    expect(texts(held)).toEqual(["written before the channel was closed"]);
    expect(held[0].reactions).toEqual([]);
    // What was dropped is not read again, whatever a later read is told
    expect((await b.channels.receive(S)).changes).toBe(0);

    await a.channels.remove(S, SECRET, old.id);
    await b.channels.receive(S, { closed: [SECRET] });
    expect(await b.channels.messages(S, SECRET)).toEqual([]);
  });
});

describe("a channel's messages", () => {
  it("carry a message, a reply, an edit, reactions and a delete, each signed, and every member agrees on what is left", async () => {
    const { a, b, c } = await world();
    const first = await a.channels.send(S, GENERAL, { text: "Release is on Thursday, the build is green." });
    expect(first.message).toMatchObject({ mine: true, channelId: GENERAL, text: "Release is on Thursday, the build is green.", edited: false });
    expect((await b.channels.receive(S)).channels).toEqual([GENERAL]);
    const seen = await b.channels.messages(S, GENERAL);
    expect(texts(seen)).toEqual(["Release is on Thursday, the build is green."]);
    expect(seen[0]).toMatchObject({ mine: false, from: A });

    const reply = (await b.channels.send(S, GENERAL, { text: "Thursday works for me", replyTo: first.message!.id })).message!;
    expect(reply.replyTo).toMatchObject({ id: first.message!.id });
    await c.channels.receive(S);
    await c.channels.react(S, GENERAL, first.message!.id, "👍");
    await b.channels.react(S, GENERAL, first.message!.id, "👍");
    await b.channels.react(S, GENERAL, first.message!.id, "👍", false);
    await a.channels.edit(S, GENERAL, first.message!.id, "Release is on Friday, the build is green.");
    await a.channels.receive(S);
    await b.channels.receive(S);
    await c.channels.receive(S);

    for (const device of [a, b, c]) {
      const list = await device.channels.messages(S, GENERAL);
      expect(texts(list)).toEqual(["Release is on Friday, the build is green.", "Thursday works for me"]);
      expect(list[0]).toMatchObject({ edited: true, reactions: [{ emoji: "👍", count: 1 }] });
    }
    expect((await c.channels.messages(S, GENERAL))[0].reactions[0].mine).toBe(true);
    expect((await b.channels.messages(S, GENERAL))[0].reactions[0].mine).toBe(false);

    await a.channels.remove(S, GENERAL, first.message!.id);
    await b.channels.receive(S);
    await c.channels.receive(S);
    expect(texts(await b.channels.messages(S, GENERAL))).toEqual(["Thursday works for me"]);
    expect(texts(await c.channels.messages(S, GENERAL))).toEqual(["Thursday works for me"]);
  });

  it("are not taken back to an older edit sent again, and a device whose clock is behind still edits", async () => {
    const { a, b, c } = await world();
    const groupId = (await c.groups())[0].groupId;
    const sent = (await a.channels.send(S, GENERAL, { text: "first" })).message!;
    // Signed by Alice's device with a clock an hour ahead of the one that edits next
    const older: Body = { k: "edit", id: sent.id, ts: Date.now() + 3_600_000, ch: GENERAL, text: "second" };
    const bytes = encodeBody(older);
    const signed = await a.attest(groupId, bytes);
    const envelope = sealEnvelope(signed.userId, bytes, signed.signature);
    await a.send(groupId, envelope);
    await a.channels.receive(S);
    await b.channels.receive(S);
    await c.channels.receive(S);
    // Alice's own device did not take her raw send in (the group gives nothing back of its own), so Bob's view is the one to edit from
    expect(texts(await b.channels.messages(S, GENERAL))).toEqual(["second"]);
    // Carol sends Alice's signed edit again after a newer one has arrived
    await raw(a, groupId, { k: "edit", id: sent.id, ts: Date.now() + 7_200_000, ch: GENERAL, text: "third" });
    await c.send(groupId, envelope);
    await b.channels.receive(S);
    expect(texts(await b.channels.messages(S, GENERAL))).toEqual(["third"]);

    // An edit made after one from a clock that runs ahead is still newer than it
    const mine = (await a.channels.send(S, GENERAL, { text: "one" })).message!;
    const clock = vi.spyOn(Date, "now").mockReturnValueOnce(Date.now() + 3_600_000);
    await a.channels.edit(S, GENERAL, mine.id, "two");
    clock.mockRestore();
    await a.channels.edit(S, GENERAL, mine.id, "three");
    await b.channels.receive(S);
    expect(texts(await b.channels.messages(S, GENERAL))).toEqual(["third", "three"]);
  });

  it("are shown with the server's time, on the sender's device and on the others", async () => {
    const { a, b } = await world();
    const stored = new Date("2026-01-02T03:04:05.000Z");
    const create = db.current.tables.e2eeMessage.create;
    db.current.tables.e2eeMessage.create = (query) => create({ data: { ...query.data, createdAt: stored } });
    const sent = (await a.channels.send(S, GENERAL, { text: "what time is it" })).message!;
    expect(sent.at).toBe(stored.getTime());
    await b.channels.receive(S);
    expect((await b.channels.messages(S, GENERAL))[0].at).toBe(stored.getTime());
  });

  it("keep each channel apart, and a message of one channel is not changed through another", async () => {
    const { a, b } = await world();
    const one = (await a.channels.send(S, GENERAL, { text: "in general" })).message!;
    await a.channels.send(S, RANDOM, { text: "in random" });
    await b.channels.receive(S);
    expect(texts(await b.channels.messages(S, GENERAL))).toEqual(["in general"]);
    expect(texts(await b.channels.messages(S, RANDOM))).toEqual(["in random"]);
    await expect(a.channels.edit(S, RANDOM, one.id, "moved")).rejects.toThrow(/Only the sender/);
    await expect(b.channels.react(S, RANDOM, one.id, "🎉")).rejects.toThrow(/not in this channel/);
    // The same by a device that does not check: it signs an edit, a reaction and a delete that name the wrong channel
    const groupId = (await b.groups())[0].groupId;
    await raw(a, groupId, { k: "edit", id: one.id, ts: Date.now(), ch: RANDOM, text: "moved" });
    await raw(b, groupId, { k: "react", id: one.id, ts: Date.now(), ch: RANDOM, emoji: "🎉", on: true });
    await raw(a, groupId, { k: "del", id: one.id, ts: Date.now(), ch: RANDOM });
    expect((await b.channels.receive(S)).changes).toBe(0);
    expect(texts(await b.channels.messages(S, GENERAL))).toEqual(["in general"]);
  });

  it("are the author's to edit, and the author's or a moderator's to delete; a guest's body that tries either is ignored", async () => {
    const { a, b, c } = await world();
    const groupId = (await b.groups())[0].groupId;
    const mine = (await c.channels.send(S, GENERAL, { text: "carol wrote this" })).message!;
    const alices = (await a.channels.send(S, GENERAL, { text: "alice wrote this" })).message!;
    await a.channels.receive(S);
    await b.channels.receive(S);
    await c.channels.receive(S);
    // Carol's device signs an edit and a delete of Alice's message, and Bob (a moderator) an edit of it
    await raw(c, groupId, { k: "edit", id: alices.id, ts: Date.now(), ch: GENERAL, text: "forged" });
    await raw(c, groupId, { k: "del", id: alices.id, ts: Date.now(), ch: GENERAL });
    await raw(b, groupId, { k: "edit", id: alices.id, ts: Date.now(), ch: GENERAL, text: "moderators do not edit" });
    expect((await a.channels.receive(S)).changes).toBe(0);
    expect(texts(await a.channels.messages(S, GENERAL))).toEqual(["carol wrote this", "alice wrote this"]);
    await expect(c.channels.remove(S, GENERAL, alices.id)).rejects.toThrow(/Only the sender, or an owner or a moderator above the sender/);
    // Bob, a moderator, deletes Carol's message, and everyone drops it
    await b.channels.remove(S, GENERAL, mine.id);
    await a.channels.receive(S);
    await c.channels.receive(S);
    for (const device of [a, b, c]) expect(texts(await device.channels.messages(S, GENERAL))).toEqual(["alice wrote this"]);
  });

  it("reject a message signed by one person and sent as another's, and one that names no channel", async () => {
    const { a, b, c } = await world();
    const groupId = (await c.groups())[0].groupId;
    await raw(c, groupId, { k: "msg", id: randomUUID(), ts: Date.now(), ch: GENERAL, text: "I am Alice" }, { userId: A });
    await raw(c, groupId, { k: "msg", id: randomUUID(), ts: Date.now(), text: "no channel" });
    await raw(c, groupId, { k: "msg", id: randomUUID(), ts: Date.now(), ch: "../../x", text: "a bad channel id" });
    await a.channels.send(S, GENERAL, { text: "the real one" });
    const got = await b.channels.receive(S);
    expect(got.rejected).toBeGreaterThanOrEqual(2);
    expect(texts(await b.channels.messages(S, GENERAL))).toEqual(["the real one"]);
  });

  it("carry a file as ciphertext whose name, type and key are inside the message", async () => {
    const { a, b } = await world();
    const data = new TextEncoder().encode("the quarterly plan, in full".repeat(300));
    const ref = await a.channels.attach(S, GENERAL, "quarterly-plan.pdf", "application/pdf", data);
    expect(files.uploads).toEqual([{ serverId: S, channelId: GENERAL }]);
    const stored = files.stored.get(ref.id)!;
    expect(new TextDecoder("latin1").decode(stored)).not.toContain("quarterly plan");
    const sent = (await a.channels.send(S, GENERAL, { text: "", files: [ref] })).message!;
    expect(files.sentIds).toEqual([ref.id]);
    expect(sent.files).toEqual([{ index: 0, name: "quarterly-plan.pdf", type: "application/pdf", size: data.length }]);
    await b.channels.receive(S);
    const got = await b.channels.download(S, sent.id, 0);
    expect(got).toMatchObject({ name: "quarterly-plan.pdf", type: "application/pdf" });
    expect(new TextDecoder().decode(got.data)).toBe(new TextDecoder().decode(data));
    // A damaged ciphertext is refused
    const damaged = stored.slice();
    damaged[damaged.length - 5] ^= 1;
    files.stored.set(ref.id, damaged);
    await expect(b.channels.download(S, sent.id, 0)).rejects.toBeInstanceOf(FileIntegrityError);
    // Deleting the message removes the ciphertext its sender uploaded
    await a.channels.remove(S, GENERAL, sent.id);
    expect(files.removed).toContain(ref.id);
  });

  it("remove the file of a message an admin deleted, from the device of the person who uploaded it", async () => {
    const { a, b, c } = await world();
    const ref = await c.channels.attach(S, GENERAL, "x.png", "image/png", new Uint8Array(2000));
    const sent = (await c.channels.send(S, GENERAL, { text: "look", files: [ref] })).message!;
    await b.channels.receive(S);
    await b.channels.remove(S, GENERAL, sent.id);
    expect(files.removed).not.toContain(ref.id);
    await c.channels.receive(S);
    expect(files.removed).toContain(ref.id);
    await a.channels.receive(S);
    expect(await a.channels.messages(S, GENERAL)).toEqual([]);
  });
});

describe("a closed browser", () => {
  it("is told by Web Push of a message that mentions the person or answers theirs, and of no other message", async () => {
    for (const [key, value] of Object.entries(vapidEnv())) vi.stubEnv(key, value);
    const service = pushService();
    try {
      const { a, b, c } = await world();
      const [forBob, forCarol, forAlice] = [B, C, A].map((id) => service.subscribe(db.current, id));
      await a.channels.send(S, GENERAL, { text: "no one is named here" });
      await pushesSettled();
      expect(service.posted).toEqual([]);

      const first = await b.channels.send(S, GENERAL, { text: "Anna, a question" });
      await pushesSettled();
      expect(service.posted).toEqual([]);
      await a.channels.send(S, GENERAL, { text: `<@${B}> look at this` });
      await pushesSettled();
      expect(service.posted.map((p) => p.url)).toEqual([forBob]);

      // an answer to a person's message counts as a mention of them, an edit or a reaction counts as nothing
      await c.channels.receive(S);
      await c.channels.send(S, GENERAL, { text: "an answer", replyTo: first.message!.id });
      await pushesSettled();
      expect(service.posted.map((p) => p.url)).toEqual([forBob, forBob]);
      await a.channels.send(S, GENERAL, { text: `<@${C}> <@${A}> both` });
      await pushesSettled();
      // the sender is not told of their own message
      expect(service.posted.map((p) => p.url)).toEqual([forBob, forBob, forCarol]);
      expect(forAlice).toBeTruthy();
    } finally {
      service.stop();
    }
  });
});

describe("search, mentions and unread, on the device", () => {
  it("find a message by its words in the channel or the server, from the decrypted text, and follow an edit and a delete", async () => {
    const { a, b } = await world();
    const one = (await a.channels.send(S, GENERAL, { text: "The deployment window opens at nine" })).message!;
    await a.channels.send(S, RANDOM, { text: "Lunch plans for the deployment crew" });
    await a.channels.send(S, GENERAL, { text: "Unrelated chatter about hiking" });
    await b.channels.receive(S);
    const hits = await b.channels.search(S, "deploy");
    expect(hits.map((h) => h.message.channelId).sort()).toEqual([GENERAL, RANDOM]);
    expect((await b.channels.search(S, "deploy", { channelId: RANDOM })).map((h) => h.message.text)).toEqual(["Lunch plans for the deployment crew"]);
    expect(await b.channels.search(S, "nonexistent")).toEqual([]);
    await a.channels.edit(S, GENERAL, one.id, "The release window opens at nine");
    await b.channels.receive(S);
    expect((await b.channels.search(S, "deployment", { channelId: GENERAL })).length).toBe(0);
    expect((await b.channels.search(S, "release window")).map((h) => h.message.id)).toEqual([one.id]);
    await a.channels.remove(S, GENERAL, one.id);
    await b.channels.receive(S);
    expect(await b.channels.search(S, "release")).toEqual([]);
    // The device that has not received a message cannot find it: nothing is searched on the server
    const late = (await a.channels.send(S, GENERAL, { text: "A late note about caching" })).message!;
    expect(await b.channels.search(S, "caching")).toEqual([]);
    await b.channels.receive(S);
    expect((await b.channels.search(S, "caching"))[0].message.id).toBe(late.id);
  });

  it("know a mention from the token in the decrypted text, and count it in the unread of its channel", async () => {
    const { a, b, c } = await world();
    await a.channels.send(S, GENERAL, { text: `Bertil <@${B}>, can you review this?` });
    await a.channels.send(S, GENERAL, { text: "an ordinary message" });
    await a.channels.send(S, RANDOM, { text: `<@${B}> <@${C}> lunch?` });
    await b.channels.receive(S);
    await c.channels.receive(S);
    const mine = await b.channels.mentions(S);
    expect(mine.map((m) => m.text)).toEqual([`<@${B}> <@${C}> lunch?`, `Bertil <@${B}>, can you review this?`]);
    expect(mine.every((m) => m.mentionsMe)).toBe(true);
    expect((await b.channels.mentions(S, { channelId: GENERAL })).map((m) => m.channelId)).toEqual([GENERAL]);
    expect((await c.channels.mentions(S)).map((m) => m.channelId)).toEqual([RANDOM]);
    expect(await a.channels.mentions(S)).toEqual([]);
    const unread = await b.channels.unread(S);
    expect(unread.channels).toEqual({ [GENERAL]: { count: 2, mentions: 1, replies: 0 }, [RANDOM]: { count: 1, mentions: 1, replies: 0 } });
    expect(unread.pending).toBe(0);
  });

  it("take the first 20 people a text names, so a message made of tokens is stored and alerts nobody after them", async () => {
    const { a, b, c } = await world();
    const others = Array.from({ length: 19 }, () => `<@${randomUUID()}>`);
    await a.channels.send(S, GENERAL, { text: [...others, `<@${B}>`, `<@${C}>`].join(" ") });
    await b.channels.receive(S);
    await c.channels.receive(S);
    expect(await b.channels.mentions(S)).toHaveLength(1);
    expect(await c.channels.mentions(S)).toEqual([]);
    expect((await c.channels.unread(S)).channels).toEqual({ [GENERAL]: { count: 1, mentions: 0, replies: 0 } });
  });

  it("count unread from the read markers: reading a channel clears it, a new message from someone else counts again, one's own never does", async () => {
    const { a, b } = await world();
    await a.channels.send(S, GENERAL, { text: "one" });
    await a.channels.send(S, GENERAL, { text: "two" });
    // What the server holds that Bob has not opened is an upper bound
    expect((await b.channels.unread(S)).pending).toBeGreaterThan(0);
    await b.channels.receive(S);
    expect((await b.channels.unread(S)).channels[GENERAL].count).toBe(2);
    await b.channels.markRead(S, GENERAL);
    expect((await b.channels.unread(S)).channels).toEqual({});
    await b.channels.send(S, GENERAL, { text: "my own" });
    expect((await b.channels.unread(S)).channels).toEqual({});
    await a.channels.send(S, GENERAL, { text: "three" });
    await b.channels.receive(S);
    expect((await b.channels.unread(S)).channels[GENERAL].count).toBe(1);
  });
});

describe("who reads what", () => {
  it("gives a person who joins later nothing from before their join, and what is sent after", async () => {
    const { a, b } = await world();
    await a.channels.send(S, GENERAL, { text: "before dave: the launch codes are secret" });
    const gone = (await b.channels.send(S, GENERAL, { text: "before dave, deleted" })).message!;
    await b.channels.remove(S, GENERAL, gone.id);
    // Dave sets up his first device, asks to join the server's group and is admitted by an owner
    const d = await device("dave");
    await provision(d);
    expect((await d.channels.open(S)).joined).toBe(false);
    await approve(a, await a.channels.groupOf(S), D);
    expect((await a.channels.admit(S)).added).toHaveLength(1);
    expect((await d.channels.open(S)).joined).toBe(true);
    const caught = await d.channels.receive(S);
    expect(caught.changes).toBe(0);
    expect(await d.channels.messages(S, GENERAL)).toEqual([]);
    expect(await d.channels.search(S, "launch")).toEqual([]);
    expect(await d.channels.mentions(S)).toEqual([]);
    await a.channels.send(S, GENERAL, { text: "after dave: welcome" });
    await d.channels.receive(S);
    expect(texts(await d.channels.messages(S, GENERAL))).toEqual(["after dave: welcome"]);
    // The server holds the earlier ciphertext and hands it over, and it opens to nothing
    const group = db.current.tables.e2eeGroup.rows[0].id;
    const page = await call(groupMessages.GET, "dave", { url: `http://localhost/api/e2ee/groups/${group}/messages?after=0`, params: { groupId: group } });
    expect(page.status).toBe(200);
    expect((page.data as { messages: unknown[] }).messages.length).toBeGreaterThan(2);
  });

  it("gives nothing to a person who is removed from the server, and the server stops serving them at once", async () => {
    const { a, c } = await world();
    await a.channels.send(S, GENERAL, { text: "while carol was in" });
    await c.channels.receive(S);
    expect(texts(await c.channels.messages(S, GENERAL))).toEqual(["while carol was in"]);
    // Carol is kicked: the server cuts her off, tells an admin, and the admin's device commits her out
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== C);
    const group = db.current.tables.e2eeGroup.rows[0].id;
    await announceRemovals({ serverId: S });
    const cut = await call(groupMessages.GET, "carol", { url: `http://localhost/api/e2ee/groups/${group}/messages?after=0`, params: { groupId: group } });
    expect(cut.status).toBe(404);
    expect((await a.channels.syncDevices(S, [A, B, D])).skipped).toEqual([D]);
    await a.channels.send(S, GENERAL, { text: "after carol left" });
    // Her device is told it is out, reads nothing of what came after, and keeps what it had
    expect((await c.channels.receive(S)).changes).toBe(0);
    expect((await c.groups()).every((g) => g.removed)).toBe(true);
    expect(texts(await c.channels.messages(S, GENERAL))).toEqual(["while carol was in"]);
  });
});

describe("what the live stream carries", () => {
  /** A device of Carol's that is up to date and has read the log of each sender, the messages of its stream, and what it asks. */
  async function listening() {
    const { a, b, opened } = await world();
    const asked: string[] = [];
    const c = await device("carol", asked);
    await a.channels.send(S, GENERAL, { text: "from Alice" });
    await b.channels.send(S, GENERAL, { text: "from Bob" });
    await c.channels.receive(S);
    const heard: Extract<DirectEvent, { type: "e2ee.message" }>[] = [];
    const stop = subscribeUser(C, (event) => {
      if (event.type === "e2ee.message" && event.groupId === opened.groupId) heard.push(event);
    });
    asked.length = 0;
    const general = async () => texts(await c.channels.messages(S, GENERAL));
    return { a, b, c, heard, asked, stop, general, groupId: opened.groupId! };
  }

  it("is taken in and read with no request when it is the next one of the epoch", async () => {
    const { a, c, heard, asked, stop, general } = await listening();
    await a.channels.send(S, GENERAL, { text: "carried" });
    stop();
    expect(await c.deliver(heard[0])).toBe(true);
    await c.channels.receive(S, { held: true });
    expect(await general()).toEqual(["from Alice", "from Bob", "carried"]);
    // the same one again changes nothing
    expect(await c.deliver(heard[0])).toBe(true);
    await c.channels.receive(S, { held: true });
    expect(await general()).toHaveLength(3);
    expect(asked).toEqual([]);
  });

  it("is left for a catch-up when one was missed or the epoch has moved", async () => {
    const { a, c, heard, stop, general, groupId } = await listening();
    await a.channels.send(S, GENERAL, { text: "missed" });
    await a.channels.send(S, GENERAL, { text: "after a gap" });
    expect(await c.deliver(heard[1])).toBe(false);
    await c.channels.receive(S);
    expect(await general()).toEqual(["from Alice", "from Bob", "missed", "after a gap"]);
    expect(await c.deliver(heard[0])).toBe(true);
    await a.commit(groupId);
    await a.channels.send(S, GENERAL, { text: "new epoch" });
    stop();
    expect(await c.deliver(heard[2])).toBe(false);
    await c.channels.receive(S);
    expect((await general()).at(-1)).toBe("new epoch");
  });

  it("is kept when another tab takes it in while this one is still reading the message before it", async () => {
    const { a, c, heard, stop, general } = await listening();
    const other = await device("carol");
    await a.channels.send(S, GENERAL, { text: "first of two" });
    await a.channels.send(S, GENERAL, { text: "second of two" });
    stop();
    await c.deliver(heard[0]);
    const check = c.checkAttestations.bind(c);
    vi.spyOn(c, "checkAttestations").mockImplementationOnce(async (...args) => {
      await other.deliver(heard[1]);
      return check(...args);
    });
    await c.channels.receive(S, { held: true });
    await other.channels.receive(S, { held: true });
    expect(await general()).toEqual(["from Alice", "from Bob", "first of two", "second of two"]);
  });

  it("is not dropped on the page's old word that its channel is private", async () => {
    const { a, c, heard, stop, general } = await listening();
    await a.channels.send(S, GENERAL, { text: "made public again" });
    stop();
    await c.deliver(heard[0]);
    expect(await c.channels.receive(S, { closed: [GENERAL], held: true })).toMatchObject({ behind: true });
    await c.channels.receive(S, { closed: [] });
    expect(await general()).toContain("made public again");
  });

  it("asks who the admins are when it takes somebody's message away", async () => {
    const { b, c, heard, asked, stop, general } = await listening();
    // A guest's message, which a moderator may take away
    await c.channels.send(S, GENERAL, { text: "from Carol" });
    await c.channels.receive(S);
    await b.channels.receive(S);
    const carols = (await b.channels.messages(S, GENERAL)).find((m) => m.from === C)!;
    heard.length = 0;
    asked.length = 0;
    await b.channels.remove(S, GENERAL, carols.id);
    stop();
    expect(await c.deliver(heard[0])).toBe(true);
    await c.channels.receive(S, { held: true });
    expect(await general()).toEqual(["from Alice", "from Bob"]);
    expect(asked.filter((url) => /\/groups\/[^/]+$/.test(url))).toHaveLength(1);
  });

  it("keeps a delete for the next read when the server cannot be asked who the admins are", async () => {
    const { b, c, heard, stop, general } = await listening();
    await c.channels.send(S, GENERAL, { text: "from Carol" });
    // Carol's list of admins is from before Bob was made a moderator again
    const bob = db.current.tables.member.rows.find((m) => m.userId === B)!;
    bob.role = "GUEST";
    await c.channels.receive(S);
    bob.role = "MODERATOR";
    await b.channels.receive(S);
    const carols = (await b.channels.messages(S, GENERAL)).find((m) => m.from === C)!;
    heard.length = 0;
    await b.channels.remove(S, GENERAL, carols.id);
    stop();
    expect(await c.deliver(heard[0])).toBe(true);
    const offline = vi.spyOn(E2eeApi.prototype, "group").mockRejectedValueOnce(new Error("offline"));
    await c.channels.receive(S, { held: true }).catch(() => undefined);
    offline.mockRestore();
    await c.channels.receive(S, { held: true });
    expect(await general()).toEqual(["from Alice", "from Bob"]);
  });

  it("keeps a name key for the next read when it could not be taken", async () => {
    const { a, c, heard, stop, groupId } = await listening();
    await a.names.createKey(S);
    await a.names.publishKey(groupId, S);
    stop();
    // The page's read, with a failure to take the key swallowed as the page does
    const read = () =>
      readServerGroup({
        device: c,
        serverId: S,
        delivered: heard[0],
        takeNames: (held) => c.names.receiveKeys(groupId, S, { held }).then(() => true, () => false),
        privateChannels: () => [],
        closedChannels: async () => [],
        renewNames: async () => {},
        checkBuilds: async () => {},
      });
    const offline = vi.spyOn(E2eeApi.prototype, "group").mockRejectedValueOnce(new Error("offline"));
    await read();
    offline.mockRestore();
    expect(await c.names.hasKey(S)).toBe(false);
    await read();
    expect(await c.names.hasKey(S)).toBe(true);
  });

  it.each([
    ["is taken and drawn when it comes between the read of the keys and the read of the channels", false],
    ["waits for the next read when it comes there and cannot be taken", true],
  ])("a name key %s", async (_title, fails) => {
    const { a, c, stop, groupId } = await listening();
    stop();
    await a.names.createKey(S);
    let looks = 0;
    let offline: { mockRestore(): void } | undefined;
    const read = () =>
      readServerGroup({
        device: c,
        serverId: S,
        takeNames: async (held) => {
          await c.names.receiveKeys(groupId, S, { held });
          // The owner's device sends the key just after the page looked for one
          if (looks++ === 0) {
            await a.names.publishKey(groupId, S);
            const real = c.names.receiveKeys.bind(c.names);
            if (fails) offline = vi.spyOn(c.names, "receiveKeys").mockRejectedValueOnce(new Error("offline")).mockImplementation(real);
          }
          return true;
        },
        privateChannels: () => [],
        closedChannels: async () => [],
        renewNames: async () => {},
        checkBuilds: async () => {},
      });
    await read();
    expect(await c.names.hasKey(S)).toBe(!fails);
    // The second look is the one that draws the name
    expect(looks).toBe(fails ? 1 : 2);
    offline?.mockRestore();
    await read();
    expect(await c.names.hasKey(S)).toBe(true);
  });

  it("is checked against the key read before only until the key log is said to have changed", async () => {
    const { a, c, heard, asked, stop, general } = await listening();
    // Alice's log gets a reset with another identity: the pages are told, and what her old key signs is no longer hers
    const rows = db.current.tables.e2eeKeyLogEntry.rows.filter((r) => r.userId === A);
    const { identityKey, version, head } = await foldKeyLog(A, rows.map((r) => ({ seq: Number(r.seq), prevHash: toB64u(r.prevHash), entry: toB64u(r.entry), hash: toB64u(r.hash) })));
    const prev = fromB64u(head);
    const entry = await signLogEntry(await newIdentity(), { kind: LOG_KIND.reset, userId: A, version: version + 1, devices: [], at: Date.now() });
    db.current.tables.e2eeKeyLogEntry.rows.push({ seq: BigInt(999), userId: A, prevHash: Buffer.from(prev), entry: Buffer.from(entry), hash: createHash("sha256").update(prev).update(entry).digest(), createdAt: new Date() });
    expect(identityKey).toBeTruthy();
    await c.forgetKeys(A);
    await a.channels.send(S, GENERAL, { text: "signed with the old key" }).catch(() => undefined);
    stop();
    for (const event of heard) await c.deliver(event);
    expect(await c.channels.receive(S, { held: true })).toMatchObject({ rejected: heard.length });
    expect(heard.length).toBeGreaterThan(0);
    expect(asked.filter((url) => url.includes(`/users/${A}/key-log`))).not.toHaveLength(0);
    expect(await general()).toEqual(["from Alice", "from Bob"]);
  });
});

describe("what the server holds", () => {
  it("is ciphertext only: a dump of the database holds no word of any channel, name, file or mention", async () => {
    const { a, b, c } = await world();
    // Who was let in is said to the group before anybody writes
    const setUp = db.current.tables.e2eeMessage.rows.length;
    const secrets = ["the launch codes are 4-8-15-16-23-42", "quarterly-plan.pdf", "Dinner at Bistro Kronan", "an edited secret", "mention-bait"];
    const ref = await a.channels.attach(S, GENERAL, "quarterly-plan.pdf", "application/pdf", new TextEncoder().encode("contents of the plan"));
    const m1 = (await a.channels.send(S, GENERAL, { text: secrets[0], files: [ref] })).message!;
    await b.channels.receive(S);
    await b.channels.send(S, RANDOM, { text: `${secrets[2]} <@${C}> ${secrets[4]}`, replyTo: undefined });
    await c.channels.receive(S);
    await c.channels.react(S, GENERAL, m1.id, "🔥");
    await a.channels.edit(S, GENERAL, m1.id, secrets[3]);
    const m2 = (await b.channels.send(S, GENERAL, { text: "to be deleted: plain words" })).message!;
    await b.channels.remove(S, GENERAL, m2.id);
    await a.channels.receive(S);

    const dump = db.current.dump();
    // Every table of the encrypted store (the plaintext app's own tables of servers and channels are not part of it)
    const store = Object.fromEntries(Object.entries(db.current.tables).filter(([name]) => name.startsWith("e2ee")));
    const everything = JSON.stringify(store, (_k, v) => (typeof v === "bigint" ? v.toString() : v?.type === "Buffer" ? Buffer.from(v.data).toString("latin1") : v));
    // Whole phrases and ids, which random bytes do not spell by chance (the dump holds bytes as hex, so the emoji is looked for in hex too)
    for (const readable of [...secrets, "plain words", "launch codes", "Bistro Kronan", GENERAL, RANDOM, "<@u-carol>", "contents of the plan"]) {
      expect(dump, readable).not.toContain(readable);
      expect(everything, readable).not.toContain(readable);
    }
    expect(dump).not.toContain(Buffer.from("🔥").toString("hex"));
    // What it does hold is the group's ciphertext, one row for each of the six things sent: two messages, a reaction, an edit, a message and its delete (read markers go to another group)
    const stored = db.current.tables.e2eeMessage.rows.filter((r) => r.groupId === db.current.tables.e2eeGroup.rows[0].id);
    expect(stored.length - setUp).toBe(6);
    for (const row of stored) {
      expect(Object.keys(row).sort()).toEqual(["ciphertext", "clientId", "createdAt", "epoch", "groupId", "id", "seq"]);
      expect(Buffer.isBuffer(row.ciphertext)).toBe(true);
    }
    // Only the "channel" table of the server's own plaintext app names a channel; the encrypted store has no column for one
    expect(Object.keys(db.current.tables.e2eeGroup.rows[0]).sort()).toEqual(["channelId", "closedAt", "closedChannelId", "createdAt", "epoch", "firstSeq", "id", "nextSeq", "restartedAt", "serverId", "unstoredById"]);
    expect(db.current.tables.e2eeGroup.rows[0].channelId).toBeNull();
    // Who made the group is noted only until a device says it stored it
    expect(db.current.tables.e2eeGroup.rows[0].unstoredById).toBeNull();
  });
});
