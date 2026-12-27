// @vitest-environment node
// What the plaintext routes of a channel do once the encryption switch is on: a reaction is refused with 409 end_to_end_required (as a
// message and an edit already are), a file put in a channel is ciphertext padded to a size bucket under a fixed name and type, and
// it is read by the readers of the channel once its message has been stored, by the uploader before, and by nobody else. With the
// switch off every one of them is what it was. Runs on the real routes and rbac over an in-memory database and a temporary folder.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  return { db: createFakeFilesDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { POST as UPLOAD } from "@/app/api/servers/[id]/channels/[channelId]/attachments/route";
import { POST as REACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/route";
import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { PATCH as EDIT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { DELETE as TAKE_BACK, GET as DOWNLOAD } from "@/app/api/attachments/[id]/route";
import { POST as SENT } from "@/app/api/attachments/[id]/sent/route";
import { encryptedFileSize } from "@/lib/e2ee-server/files";
import { storageUsed } from "@/lib/storage-budget";
import { cast, PRIVATE, PUBLIC, SERVER, seatTheCast } from "./private-channels-cast";
import { translateError } from "@/i18n/dictionary";
import { PRIVATE_CHANNEL_CLOSED } from "@/lib/private-channel-block";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
let dir: string;
const savedDir = process.env.UPLOADS_DIR;
const savedFlag = process.env.E2EE_ENABLED;

const bucket = (chunks: number) => {
  const out = new Uint8Array(encryptedFileSize(chunks));
  for (let at = 0; at < out.length; at += 65536) crypto.getRandomValues(out.subarray(at, at + 65536));
  return out;
};
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);

const as = (userId: string) => void (session.userId = userId);
const upload = (userId: string, channel: string, body: Uint8Array, query = "name=secret-plans.pdf") => {
  as(userId);
  return UPLOAD(new NextRequest(`http://localhost/api/upload?${query}`, { method: "POST", body: body as unknown as BodyInit, headers: { "content-type": "application/octet-stream" } }), ctx({ id: SERVER, channelId: channel }));
};
const setPrivate = (channel: string, isPrivate: boolean) => void (db.channels.find((c) => c.id === channel)!.isPrivate = isPrivate);
/** A file that was in the private channel before it took no more: put there while the channel was open. */
const uploadedBeforeTheBlock = async (userId: string) => {
  setPrivate(PRIVATE, false);
  const { attachment } = await (await upload(userId, PRIVATE, bucket(1))).json();
  setPrivate(PRIVATE, true);
  return attachment.id as string;
};
const send = (userId: string, channel: string) => {
  as(userId);
  return SEND(post("http://localhost/api/m", { clientId: crypto.randomUUID(), content: "hello", sentAt: new Date().toISOString(), sequence: 1 }), ctx({ id: SERVER, channelId: channel }));
};
const download = (userId: string, id: string) => {
  as(userId);
  return DOWNLOAD(new NextRequest(`http://localhost/api/attachments/${id}`), ctx({ id }));
};
const sent = (userId: string, id: string) => {
  as(userId);
  return SENT(new NextRequest(`http://localhost/api/attachments/${id}/sent`, { method: "POST" }), ctx({ id }));
};
const post = (url: string, json: unknown) => new NextRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-e2ee-channel-files-"));
  process.env.UPLOADS_DIR = dir;
  process.env.E2EE_ENABLED = "true";
  vi.clearAllMocks();
  db.reset();
  seatTheCast(
    { addUser: (id, name) => db.addUser(id, name ?? id), join: (u, s, r) => db.join(u, s, r), listOn: (c, u) => db.listOn(c, u) },
    () => db.addServer(SERVER, cast.owner),
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, id, { isPrivate: isPrivate(id) });
    },
  );
});
afterEach(async () => {
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
  if (savedFlag === undefined) delete process.env.E2EE_ENABLED;
  else process.env.E2EE_ENABLED = savedFlag;
  await rm(dir, { recursive: true, force: true });
});

describe("the routes that store readable channel content, with the switch on", () => {
  it("answer 409 end_to_end_required to a message, an edit and a reaction in a public channel, and store nothing", async () => {
    as(cast.member);
    const route = { id: SERVER, channelId: PUBLIC };
    const message = await SEND(post("http://localhost/api/m", { clientId: crypto.randomUUID(), content: "hello", sentAt: new Date().toISOString(), sequence: 1 }), ctx(route));
    const edit = await EDIT(new NextRequest("http://localhost/api/m", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "changed" }) }), ctx({ ...route, messageId: "m1" }));
    const react = await REACT(post("http://localhost/api/r", { emoji: "👍" }), ctx({ ...route, messageId: "m1" }));
    for (const res of [message, edit, react]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "end_to_end_required" });
    }
    expect(db.messages).toHaveLength(0);
  });

  it("also refuse a reaction in a private channel", async () => {
    as(cast.member);
    const res = await REACT(post("http://localhost/api/r", { emoji: "🎉" }), ctx({ id: SERVER, channelId: PRIVATE, messageId: "m1" }));
    expect(res.status).toBe(409);
  });

  it("tell a reader of a private channel that it is closed, and store no message and no file there", async () => {
    for (const res of [await send(cast.member, PRIVATE), await upload(cast.member, PRIVATE, bucket(1))]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: PRIVATE_CHANNEL_CLOSED });
    }
    expect(db.messages).toHaveLength(0);
    expect(db.attachments).toHaveLength(0);
    expect(await readdir(dir)).toEqual([]);
    expect(translateError("sv", PRIVATE_CHANNEL_CLOSED)).toMatch(/^Privata kanaler är tills vidare stängda/);
  });

  it("tell nobody else that the channel is private: the answer is the one any channel gives", async () => {
    for (const who of [cast.outsider, cast.stranger, cast.moderator]) {
      expect(await (await send(who, PRIVATE)).json(), who).toMatchObject({ code: "end_to_end_required" });
    }
  });

  it("leave a private channel as it was with the switch off: a message and a file are taken", async () => {
    delete process.env.E2EE_ENABLED;
    expect((await send(cast.member, PRIVATE)).status).toBe(201);
    expect((await upload(cast.member, PRIVATE, PNG, "name=plan.png")).status).toBe(201);
  });

  it("take a reaction as before while the switch is off (it gets as far as the message, which does not exist)", async () => {
    delete process.env.E2EE_ENABLED;
    as(cast.member);
    const res = await REACT(post("http://localhost/api/r", { emoji: "👍" }), ctx({ id: SERVER, channelId: PUBLIC, messageId: "missing" }));
    expect(res.status).not.toBe(409);
  });
});

describe("a file put in a channel, with the switch on", () => {
  it("is ciphertext on disk under a fixed name and type, whatever name the caller sent, and counts against the budget by its stored size", async () => {
    const body = bucket(2);
    const res = await upload(cast.member, PUBLIC, body);
    expect(res.status).toBe(201);
    const { attachment } = await res.json();
    expect(attachment).toMatchObject({ name: "encrypted", type: "application/octet-stream", size: body.length });
    expect(JSON.stringify(db.attachments)).not.toContain("secret-plans");
    expect(await readdir(dir)).toEqual([attachment.id]);
    expect(db.attachments[0]).toMatchObject({ e2ee: true, e2eeSentAt: null, channelId: PUBLIC, conversationId: null });
    expect(await storageUsed(cast.member, SERVER)).toMatchObject({ user: body.length });
  });

  it("does not read a type from the bytes, and refuses a size that is not a bucket", async () => {
    const png = bucket(1);
    png.set(PNG, 0);
    expect((await (await upload(cast.member, PUBLIC, png)).json()).attachment.type).toBe("application/octet-stream");
    const odd = await upload(cast.member, PUBLIC, new Uint8Array(70000));
    expect(odd.status).toBe(400);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it("is still refused for a person who may not read the channel, as before", async () => {
    expect((await upload(cast.outsider, PRIVATE, bucket(1))).status).toBe(404);
    expect((await upload(cast.stranger, PUBLIC, bucket(1))).status).toBe(403);
    expect(db.attachments).toHaveLength(0);
  });

  it("is the uploader's alone until they say its message was stored, then every reader's of the channel, and no one else's", async () => {
    const id = await uploadedBeforeTheBlock(cast.member);
    expect((await download(cast.member, id)).status).toBe(200);
    for (const who of [cast.owner, cast.moderator, cast.outsider, cast.stranger]) expect((await download(who, id)).status, who).toBe(404);
    // Only the uploader says it
    expect((await sent(cast.owner, id)).status).toBe(404);
    expect((await sent(cast.member, id)).status).toBe(200);
    expect((await sent(cast.member, id)).status).toBe(200);
    expect(db.attachments[0].e2eeSentAt).toBeInstanceOf(Date);
    // The private channel's readers read it. With the switch on no role reads a private channel: the owner does once listed, the
    // moderator, who is not, does not, nor the guest who is not listed, nor the stranger
    db.listOn(PRIVATE, cast.owner);
    expect((await download(cast.owner, id)).status).toBe(200);
    expect((await download(cast.moderator, id)).status).toBe(404);
    expect((await download(cast.outsider, id)).status).toBe(404);
    expect((await download(cast.stranger, id)).status).toBe(404);
    // A person taken off the list stops reading it at once
    db.channelMembers.splice(0, db.channelMembers.length);
    expect((await download(cast.member, id)).status).toBe(200); // the uploader keeps their own
    expect((await download(cast.outsider, id)).status).toBe(404);
  });

  it("is read by every member of the server for a public channel, bytes as stored", async () => {
    const body = bucket(1);
    const id = (await (await upload(cast.member, PUBLIC, body)).json()).attachment.id;
    await sent(cast.member, id);
    for (const who of [cast.owner, cast.moderator, cast.outsider]) {
      const res = await download(who, id);
      expect(res.status, who).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(body);
    }
    expect((await download(cast.stranger, id)).status).toBe(404);
  });

  it("is the uploader's to delete at any time, and nobody else's", async () => {
    const id = (await (await upload(cast.member, PUBLIC, bucket(1))).json()).attachment.id;
    await sent(cast.member, id);
    as(cast.moderator);
    expect((await TAKE_BACK(new NextRequest("http://localhost/api/a", { method: "DELETE" }), ctx({ id }))).status).toBe(404);
    as(cast.member);
    expect((await TAKE_BACK(new NextRequest("http://localhost/api/a", { method: "DELETE" }), ctx({ id }))).status).toBe(200);
    expect(db.attachments).toHaveLength(0);
    expect(await readdir(dir)).toEqual([]);
  });

  it("is a plaintext file again with the switch off: the type is read from the bytes and the name is kept", async () => {
    delete process.env.E2EE_ENABLED;
    const res = await upload(cast.member, PUBLIC, PNG, "name=plan.png");
    expect(res.status).toBe(201);
    expect((await res.json()).attachment).toMatchObject({ name: "plan.png", type: "image/png" });
    expect(db.attachments[0].e2ee).toBeFalsy();
  });
});
