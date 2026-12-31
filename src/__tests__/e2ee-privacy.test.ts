// @vitest-environment node
// What the database holds after a conversation: no readable text, no names, no kind of message. Two people talk through the real
// routes with a message, a picture and a document; the store is then dumped (every value of every end-to-end table) and
// searched for what they wrote, who they are and what they sent. The schema is checked too: no column of the end-to-end tables can hold text of
// a person's, only ids and bytes and numbers and times.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { b64, call, makeDevice, makeKeyPackage, noise, people, seal, session, type Who } from "./e2ee-helpers";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })) }));

import * as devices from "@/app/api/e2ee/devices/route";
import * as keyPackages from "@/app/api/e2ee/devices/[deviceId]/key-packages/route";
import * as claim from "@/app/api/e2ee/users/[userId]/key-packages/claim/route";
import * as keyLog from "@/app/api/e2ee/key-log/route";
import * as groups from "@/app/api/e2ee/groups/route";
import * as group from "@/app/api/e2ee/groups/[groupId]/route";
import * as commits from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as messages from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as blobs from "@/app/api/e2ee/groups/[groupId]/blobs/route";
import * as welcomes from "@/app/api/e2ee/welcomes/route";
import * as blob from "@/app/api/e2ee/blobs/[id]/route";
import * as userDevices from "@/app/api/e2ee/users/[userId]/devices/route";

const BASE = "http://localhost/api/e2ee";
const SECRETS = [
  "Hej Bertil, lösenordet till kassaskåpet är trädgård47",
  "Mötet flyttas till torsdag klockan 14",
  "semester-bilder.zip",
  "image/png",
  "application/pdf",
];
const NAMES = [people.alice.name, people.bob.name, "Anna", "Svensson", "Bertil", "Karlsson", people.alice.email, people.bob.email, "anna@", "bertil@"];
const KINDS = ["text", "image", "png", "pdf", "file", "attachment", "reply", "reaction", "emoji", "caption", "application", "audio", "video"];

beforeEach(() => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push(
    { id: "m1", userId: people.alice.id, serverId: "s1", role: "OWNER" },
    { id: "m2", userId: people.bob.id, serverId: "s1", role: "GUEST" },
  );
});

/** Alice and Bob set up, talk, send a picture and a document, and Bob reads it all. Returns what the people saw. */
async function conversation() {
  const key = randomBytes(32);
  const ok = async <T extends { status: number; data: unknown }>(r: Promise<T>, status = 201) => {
    const done = await r;
    expect(done.status, JSON.stringify(done.data)).toBe(status);
    return done;
  };
  const a = makeDevice();
  const b = makeDevice();
  await ok(call(devices.POST, "alice", { method: "POST", url: `${BASE}/devices`, body: a }));
  await ok(call(devices.POST, "bob", { method: "POST", url: `${BASE}/devices`, body: b }));
  await ok(call(keyPackages.POST, "bob", { method: "POST", url: `${BASE}/x`, params: { deviceId: b.deviceId }, body: { keyPackages: [makeKeyPackage(), makeKeyPackage({ lastResort: true })] } }));
  const created = await ok(call(groups.POST, "alice", { method: "POST", url: `${BASE}/groups`, body: { deviceId: a.deviceId, serverId: "s1" } }));
  const groupId = created.data.groupId as string;
  const claimed = await ok(call(claim.POST, "alice", { method: "POST", url: `${BASE}/x`, params: { userId: people.bob.id }, body: {} }), 200);
  expect(claimed.data.devices).toHaveLength(1);
  await ok(call(commits.POST, "alice", { method: "POST", url: `${BASE}/x`, params: { groupId }, body: { deviceId: a.deviceId, epoch: 0, commit: b64(noise(500)), welcome: b64(noise(700)), adds: [{ deviceId: b.deviceId }], removes: [] } }));
  const welcome = await ok(call(welcomes.GET, "bob", { url: `${BASE}/welcomes?deviceId=${b.deviceId}` }), 200);
  expect(welcome.data.welcomes).toHaveLength(1);

  const lines: [Who, string][] = [["alice", SECRETS[0]], ["bob", SECRETS[1]], ["alice", SECRETS[2]]];
  for (const [who, text] of lines) {
    const device = who === "alice" ? a : b;
    await ok(call(messages.POST, who, { method: "POST", url: `${BASE}/x`, params: { groupId }, body: { deviceId: device.deviceId, epoch: 1, clientId: randomUUID(), ciphertext: seal(text, key) } }));
  }
  // the picture and the document are encrypted bytes too; the file's name and type travel inside a message
  for (const bytes of [Buffer.from(seal(`${SECRETS[3]} ${SECRETS[2]}`, key), "base64url"), Buffer.from(seal(SECRETS[4], key), "base64url")]) {
    await ok(call(blobs.POST, "alice", { method: "POST", url: `${BASE}/x?deviceId=${a.deviceId}`, params: { groupId }, raw: bytes }));
  }
  await ok(call(keyLog.POST, "alice", { method: "POST", url: `${BASE}/key-log`, body: { prevHash: b64(Buffer.alloc(32)), entry: b64(noise(150)) } }));

  const read = await ok(call(messages.GET, "bob", { url: `${BASE}/groups/${groupId}/messages`, params: { groupId } }), 200);
  const state = await ok(call(group.GET, "bob", { url: `${BASE}/groups/${groupId}`, params: { groupId } }), 200);
  const theirDevices = await ok(call(userDevices.GET, "bob", { url: `${BASE}/x`, params: { userId: people.alice.id } }), 200);
  const blobId = db.current.tables.e2eeBlob.rows[0].id as string;
  const file = await ok(call(blob.GET, "bob", { url: `${BASE}/blobs/${blobId}`, params: { id: blobId } }), 200);
  return { read, state, theirDevices, file, key };
}

describe("a database dump after a conversation", () => {
  it("holds a message, a picture and a document for two people, as bytes", async () => {
    const { read } = await conversation();
    expect(read.data.messages).toHaveLength(3);
    const t = db.current.tables;
    expect(t.e2eeMessage.rows).toHaveLength(3);
    expect(t.e2eeBlob.rows).toHaveLength(2);
    expect(t.e2eeCommit.rows).toHaveLength(1);
    expect(t.e2eeWelcome.rows).toHaveLength(1);
    expect(t.e2eeKeyLogEntry.rows).toHaveLength(1);
    expect(t.e2eeGroupMember.rows).toHaveLength(2);
  });

  it("holds no readable text of the people: not what they wrote, not their names or addresses, not the kind of a message", async () => {
    await conversation();
    const dump = db.current.dump();
    expect(dump.length).toBeGreaterThan(1000);
    const forms = (text: string) => [text, text.toLowerCase(), Buffer.from(text).toString("hex"), Buffer.from(text).toString("base64"), Buffer.from(text).toString("base64url")];
    for (const needle of [...SECRETS, ...NAMES, ...SECRETS.flatMap((s) => s.split(/[\s/.-]+/).filter((w) => w.length > 3))]) {
      for (const form of forms(needle)) expect(dump.toLowerCase(), needle).not.toContain(form.toLowerCase());
    }
    // the words that would say what a thing is, in any case
    for (const kind of KINDS) expect(dump.toLowerCase(), kind).not.toContain(kind);
  });

  it("holds nothing but ids, numbers, times, the epoch and bytes: every text value is a UUID or a short id of ours", async () => {
    await conversation();
    const shapes = [/^[0-9a-f]+$/, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/, /^\d+$/, /^(true|false|null)$/, /^u-[a-z]+$/, /^s\d$/];
    for (const line of db.current.dump().split("\n")) {
      for (const value of line.split("\t")) expect(shapes.some((shape) => shape.test(value)), value.slice(0, 40)).toBe(true);
    }
  });

  it("sends the browser no name, no address and no kind either: only ids, numbers and bytes", async () => {
    const { read, state, theirDevices, file } = await conversation();
    // Encoded bytes are searched as hex: written as letters, random bytes spell a short name now and then
    const asHex = (_key: string, value: unknown) => (typeof value === "string" && /^[\w-]{40,}$/.test(value) ? Buffer.from(value, "base64url").toString("hex") : value);
    const wire = (JSON.stringify([read.data, state.data, theirDevices.data], asHex) + file.data.toString("hex")).toLowerCase();
    for (const needle of [...NAMES, ...SECRETS, "email", "name"]) {
      expect(wire, needle).not.toContain(needle.toLowerCase());
      expect(wire, `${needle}, as bytes`).not.toContain(Buffer.from(needle).toString("hex"));
    }
    expect(Object.keys(read.data.messages[0]).sort()).toEqual(["ciphertext", "createdAt", "epoch", "id", "seq"]);
  });

  it("keeps the message readable only with the key: the stored bytes are not the text", async () => {
    const { key } = await conversation();
    const first = db.current.tables.e2eeMessage.rows.find((r) => r.seq === BigInt(1))!;
    const bytes = first.ciphertext as Buffer;
    expect(bytes.includes(Buffer.from("kassaskåpet"))).toBe(false);
    expect(key.length).toBe(32);
  });
});

describe("the schema of the end-to-end tables", () => {
  const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");
  const models = [...schema.matchAll(/^model (E2ee\w+) \{([\s\S]*?)^\}/gm)].map((m) => ({
    name: m[1],
    fields: m[2]
      .split("\n")
      .map((l) => l.replace(/\/\/.*$/, "").trim())
      .filter((l) => l && !l.startsWith("@@"))
      .map((l) => {
        const [field, type] = l.split(/\s+/);
        return { field, type: type.replace("?", "").replace("[]", ""), line: l };
      }),
  }));

  it("finds the fifteen tables: the ten of the store, the recovery of an identity, a passkey's wrap of it, the enrolment requests, and the two that bind a group to a conversation or to a person's own devices", () => {
    expect(models.map((m) => m.name).sort()).toEqual(
      [
        "E2eeBlob",
        "E2eeCommit",
        "E2eeDevice",
        "E2eeDirect",
        "E2eeEnrolment",
        "E2eeGroup",
        "E2eeGroupMember",
        "E2eeKeyLogEntry",
        "E2eeKeyPackage",
        "E2eeMessage",
        "E2eePendingJoin",
        "E2eeRecovery",
        "E2eeRecoveryPasskey",
        "E2eeSelfGroup",
        "E2eeWelcome",
      ].sort(),
    );
  });

  it("has no text column except ids: nothing to hold a name, a message, a file name or a type", () => {
    for (const { name, fields } of models) {
      for (const { field, type } of fields) {
        if (type !== "String") continue;
        expect(field === "id" || /Id$/.test(field) || field === "clientId", `${name}.${field}`).toBe(true);
      }
    }
  });

  it("names no column after text, a name or a kind", () => {
    const banned = /^(name|title|label|content|text|body|message|caption|filename|fileName|mime|mimeType|type|kind|contentType|email|description|topic)$/i;
    for (const { name, fields } of models) for (const { field } of fields) expect(field, name).not.toMatch(banned);
  });

  it("holds only ids, bytes, numbers, times, a flag and relations", () => {
    const allowed = new Set(["String", "Bytes", "BigInt", "Int", "Boolean", "DateTime"]);
    const modelNames = new Set(models.map((m) => m.name).concat(["User", "Server", "Passkey", "Conversation", "Channel"]));
    for (const { name, fields } of models) for (const { field, type } of fields) expect(allowed.has(type) || modelNames.has(type), `${name}.${field}: ${type}`).toBe(true);
  });
});
