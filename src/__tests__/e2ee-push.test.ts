// @vitest-environment node
// Web Push to a closed browser while the encryption switch is on, on the real routes with the in-memory database of the e2ee tests.
// The push service is a stand-in for `fetch`: the test reads the very bytes the server posts, decrypts them as the browser would
// (RFC 8291, written here on its own from the RFC) and checks that what the alert holds is the same two words for everyone.
import { createDecipheriv, createECDH, createPublicKey, createVerify, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, makeDevice, noise, people, session, type Who } from "./e2ee-helpers";
import { PUSH_ADDRESS } from "./e2ee-push-fakes";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));
vi.mock("@/lib/direct", async (importActual) => ({ ...(await importActual<typeof import("@/lib/direct")>()), mayMessage: async () => true }));

import * as devices from "@/app/api/e2ee/devices/route";
import * as messages from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as direct from "@/app/api/e2ee/direct/[conversationId]/route";
import * as push from "@/app/api/e2ee/push/route";
import { pushPayload, pushesSettled } from "@/lib/e2ee-server/push";
import { encryptPayload, isPushEndpoint, vapidAuthorization, vapidConfig } from "@/lib/e2ee-server/webpush";

const BASE = "http://localhost/api/e2ee";

// ---- the browser's side: a subscription's keys, and RFC 8291 read back ----
function browser() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    endpoint: `${PUSH_ADDRESS}${randomUUID()}`,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") },
    /** The plaintext of one aes128gcm body, read as a browser reads it. */
    open(body: Buffer): string {
      const salt = body.subarray(0, 16);
      const recordSize = body.readUInt32BE(16);
      const idLength = body[20];
      const serverPublic = body.subarray(21, 21 + idLength);
      const sealed = body.subarray(21 + idLength);
      expect(recordSize).toBeGreaterThanOrEqual(sealed.length);
      const secret = ecdh.computeSecret(serverPublic);
      const ikm = Buffer.from(hkdfSync("sha256", secret, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), serverPublic]), 32));
      const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
      const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
      const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      const record = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
      expect(record[record.length - 1]).toBe(2);
      return record.subarray(0, record.length - 1).toString("utf8");
    },
  };
}
type Browser = ReturnType<typeof browser>;

// ---- the push service ----
interface Posted {
  url: string;
  headers: Record<string, string>;
  body: Buffer;
}
let posted: Posted[] = [];
let answer = 201;
const realFetch = globalThis.fetch;

const vapid = (() => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  // Node leaves out a leading zero byte, which one key in 256 has, and a key of 31 bytes is refused
  const privateKey = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32);
  return { VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString("base64url"), VAPID_PRIVATE_KEY: privateKey.toString("base64url"), VAPID_SUBJECT: "mailto:ops@thecord.example" };
})();

beforeEach(() => {
  db.current = createFakeE2eeDb();
  posted = [];
  answer = 201;
  vi.stubEnv("E2EE_ENABLED", "true");
  for (const [key, value] of Object.entries(vapid)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    posted.push({ url: String(url), headers: init.headers as Record<string, string>, body: Buffer.from(init.body as Uint8Array) });
    return new Response(null, { status: answer });
  });
  db.current.tables.member.rows.push(
    { id: "m1", userId: people.alice.id, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: "s1", role: "GUEST" },
    { id: "m3", userId: people.carol.id, serverId: "s1", role: "GUEST" },
    { id: "m4", userId: people.dave.id, serverId: "s2", role: "OWNER" },
  );
  const [one, two] = [people.alice.id, people.bob.id].sort();
  db.current.tables.conversation.rows.push({ id: "conv-ab", userOneId: one, userTwoId: two });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.stubGlobal("fetch", realFetch);
});

async function register(who: Who) {
  const d = makeDevice();
  expect((await call(devices.POST, who, { method: "POST", url: `${BASE}/devices`, body: d })).status).toBe(201);
  return d;
}
async function subscribe(who: Who, language: "en" | "sv" = "en") {
  const b = browser();
  const r = await call(push.PUT, who, { method: "PUT", url: `${BASE}/push`, body: { endpoint: b.endpoint, keys: b.keys, language } });
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return b;
}
/** A group the server holds with these people's devices in it, the way an accepted commit leaves it. */
async function groupOf(opts: { serverId?: string; channelId?: string; who: Who[] }) {
  const id = randomUUID();
  db.current.tables.e2eeGroup.rows.push({ id, serverId: opts.serverId ?? null, channelId: opts.channelId ?? null, closedAt: null, epoch: BigInt(0), nextSeq: BigInt(0), createdAt: new Date() });
  const devs: Record<string, Awaited<ReturnType<typeof register>>> = {};
  for (const who of opts.who) {
    devs[who] = await register(who);
    db.current.tables.e2eeGroupMember.rows.push({ groupId: id, deviceId: devs[who].deviceId, userId: people[who].id, addedEpoch: BigInt(0), createdAt: new Date() });
  }
  return { id, devs };
}
const send = (who: Who, groupId: string, deviceId: string, notify?: string[]) =>
  call(messages.POST, who, { method: "POST", url: `${BASE}/groups/${groupId}/messages`, params: { groupId }, body: { deviceId, epoch: 0, clientId: randomUUID(), ciphertext: b64(noise(120)), ...(notify ? { notify } : {}) } });

describe("the subscription routes", () => {
  it("keep a browser's subscription for the caller, replace it, move it, and forget it", async () => {
    const b = await subscribe("bob", "sv");
    expect(db.current.tables.pushSubscription.rows).toMatchObject([{ userId: people.bob.id, endpoint: b.endpoint, language: "sv" }]);
    // the same browser again is one row; another person on that browser takes it over
    await call(push.PUT, "bob", { method: "PUT", url: `${BASE}/push`, body: { endpoint: b.endpoint, keys: b.keys, language: "en" } });
    await call(push.PUT, "carol", { method: "PUT", url: `${BASE}/push`, body: { endpoint: b.endpoint, keys: b.keys, language: "en" } });
    expect(db.current.tables.pushSubscription.rows).toMatchObject([{ userId: people.carol.id, language: "en" }]);
    // only the owner's own row can be deleted
    await call(push.DELETE, "bob", { method: "DELETE", url: `${BASE}/push`, body: { endpoint: b.endpoint } });
    expect(db.current.tables.pushSubscription.rows).toHaveLength(1);
    await call(push.DELETE, "carol", { method: "DELETE", url: `${BASE}/push`, body: { endpoint: b.endpoint } });
    expect(db.current.tables.pushSubscription.rows).toHaveLength(0);
  });

  it("answer the public key, and refuse a subscription that is not a push service's https address", async () => {
    expect((await call(push.GET, "bob", { url: `${BASE}/push` })).data).toEqual({ publicKey: vapid.VAPID_PUBLIC_KEY });
    const b = browser();
    for (const endpoint of ["http://push.example.test/x", "https://localhost/x", "https://127.0.0.1/x", "https://10.0.0.1:8443/x", "https://user:pw@push.example.test/x", "not a url"]) {
      const r = await call(push.PUT, "bob", { method: "PUT", url: `${BASE}/push`, body: { endpoint, keys: b.keys, language: "en" } });
      expect(r.status, endpoint).toBe(400);
    }
    expect((await call(push.PUT, "bob", { method: "PUT", url: `${BASE}/push`, body: { endpoint: b.endpoint, keys: { p256dh: "x", auth: "y" }, language: "en" } })).status).toBe(400);
    expect(db.current.tables.pushSubscription.rows).toHaveLength(0);
  });

  it("refuse an address outside the known push services, a lookalike of one included, and keep nothing", async () => {
    const b = browser();
    for (const host of [
      "push.example.test",
      "evil.example",
      "fcm.googleapis.com.evil.example",
      "evilfcm.googleapis.com",
      "storage.googleapis.com",
      "push.apple.com",
      "push.apple.com.evil.example",
      "evilpush.services.mozilla.com",
      "notify.windows.com.evil.example",
    ]) {
      const r = await call(push.PUT, "bob", { method: "PUT", url: `${BASE}/push`, body: { endpoint: `https://${host}/send/abc`, keys: b.keys, language: "en" } });
      expect(r.status, host).toBe(400);
    }
    expect(db.current.tables.pushSubscription.rows).toHaveLength(0);
  });

  it("take an address of each known push service", async () => {
    const b = browser();
    const addresses = [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://android.googleapis.com/gcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/abc",
      "https://wns2-am3p.notify.windows.com/w/?token=abc",
    ];
    for (const endpoint of addresses) {
      const r = await call(push.PUT, "bob", { method: "PUT", url: `${BASE}/push`, body: { endpoint, keys: b.keys, language: "en" } });
      expect(r.status, endpoint).toBe(200);
    }
    expect(db.current.tables.pushSubscription.rows.map((r) => r.endpoint)).toEqual(addresses);
  });

  it("keeps ten browsers a person, dropping the oldest", async () => {
    const first = await subscribe("bob");
    for (let i = 0; i < 10; i++) await subscribe("bob");
    const rows = db.current.tables.pushSubscription.rows;
    expect(rows).toHaveLength(10);
    expect(rows.some((r) => r.endpoint === first.endpoint)).toBe(false);
  });

  it("is 404 while the switch is off, 401 for a visitor, and has no key to give while none is set", async () => {
    vi.stubEnv("E2EE_ENABLED", "");
    expect((await call(push.GET, "bob", { url: `${BASE}/push` })).status).toBe(404);
    expect((await call(push.PUT, "bob", { method: "PUT", url: `${BASE}/push`, body: {} })).status).toBe(404);
    vi.stubEnv("E2EE_ENABLED", "true");
    expect((await call(push.GET, undefined, { url: `${BASE}/push` })).status).toBe(401);
    vi.stubEnv("VAPID_PUBLIC_KEY", "");
    expect((await call(push.GET, "bob", { url: `${BASE}/push` })).data).toEqual({ publicKey: null });
    const b = browser();
    expect((await call(push.PUT, "bob", { method: "PUT", url: `${BASE}/push`, body: { endpoint: b.endpoint, keys: b.keys, language: "en" } })).status).toBe(409);
  });
});

describe("a direct message to a closed browser", () => {
  async function conversation() {
    const g = await groupOf({ who: ["alice", "bob"] });
    expect((await call(direct.PUT, "alice", { method: "PUT", url: `${BASE}/direct/conv-ab`, params: { conversationId: "conv-ab" }, body: { groupId: g.id, deviceId: g.devs.alice.deviceId } })).status).toBe(201);
    return g;
  }

  it("reaches the other person with the same two words, and nothing else, in the language they chose", async () => {
    const g = await conversation();
    const bobEn = await subscribe("bob", "en");
    const bobSv = await subscribe("bob", "sv");
    expect((await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id])).status).toBe(201);
    await pushesSettled();

    expect(posted).toHaveLength(2);
    const read = (b: Browser) => b.open(posted.find((p) => p.url === b.endpoint)!.body);
    expect(read(bobEn)).toBe('{"title":"TheCord","body":"You have a new message"}');
    expect(read(bobSv)).toBe('{"title":"TheCord","body":"Du har ett nytt meddelande"}');
    // what the push service sees: the headers of RFC 8030 and 8292, an encrypted body, and no word of the message
    for (const p of posted) {
      expect(p.headers["Content-Encoding"]).toBe("aes128gcm");
      expect(p.headers.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
      const everything = JSON.stringify(p.headers) + p.body.toString("latin1");
      for (const secret of [people.alice.name, people.bob.name, g.id, "conv-ab", "Anna", "Svensson"]) expect(everything).not.toContain(secret);
    }
  });

  it("sends nothing to somebody whose account is suspended, keeps their subscription, and sends again when it is over", async () => {
    const g = await conversation();
    await subscribe("bob");
    const now = Date.now();
    const alerts = async (columns: Record<string, unknown>) => {
      posted = [];
      db.current.suspensions.set(people.bob.id, columns);
      expect((await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id])).status).toBe(201);
      await pushesSettled();
      return posted.length;
    };
    expect(await alerts({ suspendedAt: new Date(now - 1000), suspendedUntil: null })).toBe(0);
    expect(await alerts({ suspendedAt: new Date(now - 1000), suspendedUntil: new Date(now + 60_000) })).toBe(0);
    expect(db.current.tables.pushSubscription.rows).toHaveLength(1);
    expect(await alerts({ suspendedAt: new Date(now - 1000), suspendedUntil: new Date(now - 1) })).toBe(1);
    expect(await alerts({ suspendedAt: null, suspendedUntil: null })).toBe(1);
  });

  it("tells nobody when the sender's device names nobody (an edit, a reaction, a delete), and never the sender", async () => {
    const g = await conversation();
    await subscribe("bob");
    const alice = await subscribe("alice");
    await send("alice", g.id, g.devs.alice.deviceId);
    await send("alice", g.id, g.devs.alice.deviceId, []);
    await send("alice", g.id, g.devs.alice.deviceId, [people.alice.id]);
    await pushesSettled();
    expect(posted).toEqual([]);
    expect(alice.endpoint).toBeTruthy();
  });

  it("does not reach a person who has no device in the group", async () => {
    const g = await conversation();
    await subscribe("carol");
    await send("alice", g.id, g.devs.alice.deviceId, [people.carol.id]);
    await pushesSettled();
    expect(posted).toEqual([]);
  });

  it("does not hold the sender's answer for the push service, and survives one that is down", async () => {
    const g = await conversation();
    await subscribe("bob");
    answer = 503;
    const r = await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id]);
    expect(r.status).toBe(201);
    await pushesSettled();
    expect(posted).toHaveLength(1);
    expect(db.current.tables.pushSubscription.rows).toHaveLength(1);
  });

  it("forgets a subscription the push service says is gone", async () => {
    const g = await conversation();
    await subscribe("bob");
    answer = 410;
    await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id]);
    await pushesSettled();
    expect(db.current.tables.pushSubscription.rows).toHaveLength(0);
  });

  it("stores the list of names with the message nowhere", async () => {
    const g = await conversation();
    await subscribe("bob");
    await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id]);
    await pushesSettled();
    // the stored message is the columns it always had: the list of names is used for the push and dropped
    const [row] = db.current.tables.e2eeMessage.rows;
    expect(Object.keys(row).sort()).toEqual(["ciphertext", "clientId", "createdAt", "epoch", "groupId", "id", "seq"]);
  });
});

describe("a mention in a server's group", () => {
  it("reaches the people named who have a device in the group, the same two words for all, and not the others", async () => {
    const g = await groupOf({ serverId: "s1", who: ["alice", "bob", "carol"] });
    const bob = await subscribe("bob");
    const carol = await subscribe("carol", "sv");
    await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id]);
    await pushesSettled();
    expect(posted.map((p) => p.url)).toEqual([bob.endpoint]);
    expect(bob.open(posted[0].body)).toBe(pushPayload("en"));

    posted = [];
    await send("carol", g.id, g.devs.carol.deviceId, [people.bob.id, people.alice.id, people.carol.id, people.dave.id]);
    await pushesSettled();
    // dave is no one of the group, alice has no subscription and the sender is not told of their own message
    expect(posted.map((p) => p.url)).toEqual([bob.endpoint]);
    expect(carol.endpoint).not.toBe(bob.endpoint);
  });

  it("holds the same bytes of meaning for every sender and every channel: nothing but title and body", async () => {
    const one = await groupOf({ serverId: "s1", who: ["alice", "bob"] });
    const two = await groupOf({ serverId: "s1", channelId: "ch-secret", who: ["alice", "bob"] });
    db.current.tables.channel.rows.push({ id: "ch-secret", serverId: "s1", name: "layoffs", isPrivate: true });
    db.current.tables.channelMember.rows.push({ channelId: "ch-secret", memberId: "m1" }, { channelId: "ch-secret", memberId: "m2" });
    const bob = await subscribe("bob");
    await send("alice", one.id, one.devs.alice.deviceId, [people.bob.id]);
    await send("alice", two.id, two.devs.alice.deviceId, [people.bob.id]);
    await pushesSettled();
    const texts = posted.map((p) => bob.open(p.body));
    expect(texts).toHaveLength(2);
    expect(new Set(texts).size).toBe(1);
    expect(Object.keys(JSON.parse(texts[0])).sort()).toEqual(["body", "title"]);
    expect(texts[0]).not.toMatch(/layoffs|ch-secret|Anna|Bertil|u-alice|u-bob/);
  });

  it("leaves out a person who muted the server or the channel, and one who was removed from the private channel", async () => {
    const g = await groupOf({ serverId: "s1", channelId: "ch1", who: ["alice", "bob", "carol"] });
    db.current.tables.channelMember.rows.push({ channelId: "ch1", memberId: "m1" }, { channelId: "ch1", memberId: "m2" });
    await subscribe("bob");
    const carol = await subscribe("carol");
    // carol is not listed on the channel any more: the server has cut her off, and she is not told
    await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id, people.carol.id]);
    await pushesSettled();
    expect(posted).toHaveLength(1);

    db.current.tables.notificationSetting.rows.push({ memberId: "m2", channelId: null, level: "MUTED" });
    posted = [];
    await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id]);
    await pushesSettled();
    expect(posted).toEqual([]);

    // the channel's own choice wins over the server's: mentions only on the channel is heard though the server is muted
    db.current.tables.notificationSetting.rows.push({ memberId: "m2", channelId: "ch1", level: "MENTIONS" });
    await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id]);
    await pushesSettled();
    expect(posted).toHaveLength(1);
    expect(carol.endpoint).toBeTruthy();
  });
});

describe("a stored address outside the known push services", () => {
  it("is never posted to, and its row goes", async () => {
    const g = await groupOf({ serverId: "s1", who: ["alice", "bob"] });
    const bob = await subscribe("bob");
    const [row] = db.current.tables.pushSubscription.rows;
    db.current.tables.pushSubscription.rows.push({ ...row, id: randomUUID(), endpoint: "https://push.example.test/send/old" });
    await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id]);
    await pushesSettled();
    expect(posted.map((p) => p.url)).toEqual([bob.endpoint]);
    expect(db.current.tables.pushSubscription.rows.map((r) => r.endpoint)).toEqual([bob.endpoint]);
  });
});

describe("with the switch off, or no keys", () => {
  it("the message route is 404 and nothing is sent when the switch is off", async () => {
    const g = await groupOf({ serverId: "s1", who: ["alice", "bob"] });
    await subscribe("bob");
    vi.stubEnv("E2EE_ENABLED", "");
    expect((await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id])).status).toBe(404);
    await pushesSettled();
    expect(posted).toEqual([]);
  });

  it("sends nothing and still stores the message when the server has no VAPID keys", async () => {
    const g = await groupOf({ serverId: "s1", who: ["alice", "bob"] });
    await subscribe("bob");
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    expect((await send("alice", g.id, g.devs.alice.deviceId, [people.bob.id])).status).toBe(201);
    await pushesSettled();
    expect(posted).toEqual([]);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(1);
  });

  it("a message without `notify` is as before: the stored message and the stream event, no push", async () => {
    const g = await groupOf({ serverId: "s1", who: ["alice", "bob"] });
    await subscribe("bob");
    expect((await send("alice", g.id, g.devs.alice.deviceId)).status).toBe(201);
    await pushesSettled();
    expect(posted).toEqual([]);
  });
});

describe("the push protocol", () => {
  it("encrypts so that only the browser's key opens it, and the same payload twice is two different bodies", () => {
    const b = browser();
    const one = encryptPayload(Buffer.from("hello"), b.keys);
    const two = encryptPayload(Buffer.from("hello"), b.keys);
    expect(b.open(one)).toBe("hello");
    expect(one.equals(two)).toBe(false);
    expect(() => browser().open(one)).toThrow();
    expect(() => encryptPayload(Buffer.from("x"), { p256dh: "AAAA", auth: b.keys.auth })).toThrow();
  });

  it("signs the VAPID token for the push service's origin with the server's key", () => {
    const config = vapidConfig(vapid)!;
    const header = vapidAuthorization("https://push.example.test/send/abc", config, 1_700_000_000_000);
    const [, token, key] = /^vapid t=(\S+), k=(\S+)$/.exec(header)!;
    expect(key).toBe(vapid.VAPID_PUBLIC_KEY);
    const [h, c, s] = token.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({ aud: "https://push.example.test", exp: 1_700_000_000 + 12 * 3600, sub: vapid.VAPID_SUBJECT });
    const point = Buffer.from(vapid.VAPID_PUBLIC_KEY, "base64url");
    const publicKey = createPublicKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
    expect(createVerify("SHA256").update(`${h}.${c}`).verify({ key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
  });

  it("reads the keys from the environment only when they are all there and well formed", () => {
    expect(vapidConfig(vapid)).not.toBeNull();
    expect(vapidConfig({})).toBeNull();
    expect(vapidConfig({ ...vapid, VAPID_SUBJECT: "ops@example.test" })).toBeNull();
    expect(vapidConfig({ ...vapid, VAPID_PRIVATE_KEY: "short" })).toBeNull();
    expect(vapidConfig({ ...vapid, VAPID_PUBLIC_KEY: "short" })).toBeNull();
  });

  it("posts only to the https address of a known push service", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://localhost/x", "https://[::1]/x", "https://169.254.169.254/x", "https://intranet/x", "https://a.internal/x", "https://fcm.googleapis.com:8443/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com./x"]) expect(isPushEndpoint(bad), bad).toBe(false);
  });
});
