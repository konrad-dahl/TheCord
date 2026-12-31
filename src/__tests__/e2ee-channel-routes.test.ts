// @vitest-environment node
// A file put in a channel is ciphertext padded to a size bucket, and it is read by the readers of the channel once its message has
// been stored, by the uploader before, and by nobody else; a private channel takes none for now. Runs on the real routes and rbac
// over an in-memory database and a temporary folder.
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
const download = (userId: string, id: string) => {
  as(userId);
  return DOWNLOAD(new NextRequest(`http://localhost/api/attachments/${id}`), ctx({ id }));
};
const sent = (userId: string, id: string) => {
  as(userId);
  return SENT(new NextRequest(`http://localhost/api/attachments/${id}/sent`, { method: "POST" }), ctx({ id }));
};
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

describe("a private channel", () => {
  it("tells a reader that it is closed, and stores no file there", async () => {
    const res = await upload(cast.member, PRIVATE, bucket(1));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: PRIVATE_CHANNEL_CLOSED });
    expect(db.attachments).toHaveLength(0);
    expect(await readdir(dir)).toEqual([]);
    expect(translateError("sv", PRIVATE_CHANNEL_CLOSED)).toMatch(/^Privata kanaler är tills vidare stängda/);
  });

  it("tells nobody else that it is private: the answer is the one a missing channel gives", async () => {
    for (const who of [cast.outsider, cast.moderator]) {
      const closed = await upload(who, PRIVATE, bucket(1));
      const never = await upload(who, "no-such-channel", bucket(1));
      expect(closed.status, who).toBe(404);
      expect(await closed.json()).toEqual(await never.json());
    }
  });

  it("gives a file to somebody put on its list afterwards, and takes it from somebody who left the list or the server", async () => {
    const id = await uploadedBeforeTheBlock(cast.owner);
    await sent(cast.owner, id);
    expect((await download(cast.member, id)).status).toBe(200);
    expect((await download(cast.outsider, id)).status).toBe(404);
    db.listOn(PRIVATE, cast.outsider);
    expect((await download(cast.outsider, id)).status).toBe(200);
    db.members.splice(db.members.findIndex((m) => m.userId === cast.outsider), 1);
    expect((await download(cast.outsider, id)).status).toBe(404);
    db.channelMembers.length = 0;
    const closed = await download(cast.member, id);
    const never = await download(cast.member, crypto.randomUUID());
    expect(closed.status).toBe(404);
    expect(await closed.json()).toEqual(await never.json());
  });

  it("lets the uploader delete their file after they came off its list", async () => {
    const id = await uploadedBeforeTheBlock(cast.member);
    db.channelMembers.length = 0;
    as(cast.member);
    expect((await TAKE_BACK(new NextRequest("http://localhost/api/a", { method: "DELETE" }), ctx({ id }))).status).toBe(200);
    expect(db.attachments).toHaveLength(0);
  });
});

describe("a file put in a channel", () => {
  it("is ciphertext on disk with nothing of the name the caller sent, and counts against the budget by its stored size", async () => {
    const body = bucket(2);
    const res = await upload(cast.member, PUBLIC, body);
    expect(res.status).toBe(201);
    const { attachment } = await res.json();
    expect(attachment).toEqual({ id: attachment.id, size: body.length });
    expect(JSON.stringify(db.attachments)).not.toContain("secret-plans");
    expect(await readdir(dir)).toEqual([attachment.id]);
    expect(db.attachments[0]).toMatchObject({ e2ee: true, e2eeSentAt: null, channelId: PUBLIC, conversationId: null });
    expect(await storageUsed(cast.member, SERVER)).toMatchObject({ user: body.length });
  });

  it("refuses a size that is not a bucket", async () => {
    expect((await upload(cast.member, PUBLIC, new Uint8Array(70000))).status).toBe(400);
    expect(await readdir(dir)).toHaveLength(0);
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
});
