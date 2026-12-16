// @vitest-environment node
// Files in an end-to-end encrypted conversation: the upload route keeps only ciphertext on disk, padded to a size bucket, with a
// fixed name and type; the budget counts the ciphertext's bytes; the other person reads it once the sender says its message was
// stored; and the plaintext path of a legacy conversation is what it was. Runs on the real routes over an in-memory database
// and a real temporary folder.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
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

import { POST as UPLOAD } from "@/app/api/conversations/[id]/attachments/route";
import { DELETE as DELETE_FILE, GET as DOWNLOAD } from "@/app/api/attachments/[id]/route";
import { POST as SENT } from "@/app/api/attachments/[id]/sent/route";
import { sweepStaleUploads } from "@/lib/attachments-db";
import { MAX_ENCRYPTED_FILE_BYTES, encryptedFileSize, isBucketSize } from "@/lib/e2ee-server/files";
import { storageUsed } from "@/lib/storage-budget";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
let dir: string;
const savedDir = process.env.UPLOADS_DIR;
const savedFlag = process.env.E2EE_ENABLED;

/** Ciphertext as a browser makes it, in effect: random bytes of exactly a bucket's size. */
const bucket = (chunks: number) => {
  const out = new Uint8Array(encryptedFileSize(chunks));
  for (let at = 0; at < out.length; at += 65536) crypto.getRandomValues(out.subarray(at, at + 65536));
  return out;
};
const request = (body: Uint8Array, query = "name=holiday.png") =>
  new NextRequest(`http://localhost/api/upload?${query}`, { method: "POST", body: body as unknown as BodyInit, headers: { "content-type": "application/octet-stream" } });
const upload = (body: Uint8Array, id = "conv1", query?: string) => UPLOAD(request(body, query), ctx({ id }));
const get = (id: string) => DOWNLOAD(new NextRequest(`http://localhost/api/attachments/${id}`), ctx({ id }));
const sent = (id: string) => SENT(new NextRequest(`http://localhost/api/attachments/${id}/sent`, { method: "POST" }), ctx({ id }));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-e2ee-files-"));
  process.env.UPLOADS_DIR = dir;
  process.env.E2EE_ENABLED = "true";
  vi.clearAllMocks();
  db.reset();
  for (const [id, name] of [["alice", "Alice"], ["bob", "Bob"], ["carol", "Carol"]] as const) db.addUser(id, name);
  db.addServer("s1", "alice");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s1", "GUEST");
  db.join("carol", "s1", "GUEST");
  db.addConversation("conv1", "alice", "bob");
  db.addConversation("legacy", "alice", "carol");
  db.e2eeDirects.push({ conversationId: "conv1", groupId: "g1" });
  session.userId = "alice";
});

afterEach(async () => {
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
  if (savedFlag === undefined) delete process.env.E2EE_ENABLED;
  else process.env.E2EE_ENABLED = savedFlag;
  await rm(dir, { recursive: true, force: true });
});

describe("the size buckets", () => {
  it("are whole chunks with a header, and only those sizes are taken", () => {
    expect(encryptedFileSize(1)).toBe(16 + 65536 + 16);
    expect(isBucketSize(encryptedFileSize(8))).toBe(true);
    expect(isBucketSize(encryptedFileSize(9))).toBe(false);
    expect(isBucketSize(1234)).toBe(false);
    // A 25 MB file (400 chunks) lands in the 448 bucket, and nothing bigger is taken
    expect(MAX_ENCRYPTED_FILE_BYTES).toBe(encryptedFileSize(448));
  });
});

describe("uploading to an encrypted conversation", () => {
  it("leaves only the ciphertext on disk, under a fixed name and type, whatever name the caller sent", async () => {
    const body = bucket(2);
    const res = await upload(body, "conv1", "name=secret-plans.pdf");
    expect(res.status).toBe(201);
    const { attachment } = await res.json();
    expect(attachment).toMatchObject({ name: "encrypted", type: "application/octet-stream", size: body.length });
    expect(JSON.stringify(db.attachments)).not.toContain("secret-plans");
    const files = await readdir(dir);
    expect(files).toEqual([attachment.id]);
    expect(new Uint8Array(await readFile(join(dir, attachment.id)))).toEqual(body);
    expect(db.attachments[0]).toMatchObject({ e2ee: true, e2eeSentAt: null });
  });

  it("does not read a type from the bytes: a PNG header in the ciphertext is still octet-stream", async () => {
    const body = bucket(1);
    body.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const { attachment } = await (await upload(body)).json();
    expect(attachment.type).toBe("application/octet-stream");
  });

  it("refuses a size that is not a bucket, and leaves nothing on disk or in the database", async () => {
    const res = await upload(new Uint8Array(70000));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/padded/);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);
  });

  it("refuses a body over the last bucket without reading it all", async () => {
    const res = await UPLOAD(
      new NextRequest("http://localhost/api/upload", { method: "POST", body: new Uint8Array(10) as unknown as BodyInit, headers: { "content-length": String(MAX_ENCRYPTED_FILE_BYTES + 1) } }),
      ctx({ id: "conv1" }),
    );
    expect(res.status).toBe(413);
  });

  it("counts the ciphertext's bytes against the person's budget", async () => {
    await upload(bucket(3));
    await upload(bucket(1));
    expect((await storageUsed("alice", null)).user).toBe(encryptedFileSize(3) + encryptedFileSize(1));
  });

  it("keeps the legacy path for a conversation with no group: the name is kept, the type is read, an odd size is fine", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
    const res = await upload(png, "legacy", "name=photo.png");
    expect(res.status).toBe(201);
    expect((await res.json()).attachment).toMatchObject({ name: "photo.png", type: "image/png", size: png.length });
    expect(db.attachments[0]).toMatchObject({ e2ee: false });
  });

  it("is for a participant only", async () => {
    session.userId = "carol";
    expect((await upload(bucket(1))).status).toBe(404);
  });
});

describe("reading and removing an encrypted file", () => {
  async function stored() {
    const body = bucket(2);
    const { attachment } = await (await upload(body)).json();
    return { id: attachment.id as string, body };
  }

  it("serves the ciphertext as a download that no browser runs, to the uploader at once and to the other person once it is sent", async () => {
    const { id, body } = await stored();
    const own = await get(id);
    expect(own.status).toBe(200);
    expect(own.headers.get("content-type")).toBe("application/octet-stream");
    expect(own.headers.get("content-disposition")).toMatch(/^attachment; filename="encrypted"/);
    expect(own.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await own.arrayBuffer())).toEqual(body);

    session.userId = "bob";
    expect((await get(id)).status).toBe(404);
    session.userId = "alice";
    expect((await sent(id)).status).toBe(200);
    expect((await sent(id)).status).toBe(200);
    session.userId = "bob";
    const theirs = await get(id);
    expect(theirs.status).toBe(200);
    expect(new Uint8Array(await theirs.arrayBuffer())).toEqual(body);
    session.userId = "carol";
    expect((await get(id)).status).toBe(404);
  });

  it("is marked sent by its uploader only, and only for an encrypted file", async () => {
    const { id } = await stored();
    session.userId = "bob";
    expect((await sent(id)).status).toBe(404);
    db.addAttachment({ id: crypto.randomUUID(), fileName: "a.png", contentType: "image/png", size: 5, uploaderId: "alice", conversationId: "legacy" });
    session.userId = "alice";
    expect((await sent(db.attachments[1].id)).status).toBe(404);
    expect((await sent("not-an-id")).status).toBe(404);
  });

  it("is kept by the sweep once sent, and removed when it never was", async () => {
    const a = await stored();
    const b = await stored();
    await sent(a.id);
    const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
    expect(await sweepStaleUploads(later)).toBe(1);
    expect(db.attachments.map((r) => r.id)).toEqual([a.id]);
    expect(await readdir(dir)).toEqual([a.id]);
    expect(b.id).not.toBe(a.id);
  });

  it("is deleted by its uploader even after it is sent (a deleted message takes its files), and by nobody else", async () => {
    const { id } = await stored();
    await sent(id);
    const del = () => DELETE_FILE(new NextRequest(`http://localhost/api/attachments/${id}`, { method: "DELETE" }), ctx({ id }));
    session.userId = "bob";
    expect((await del()).status).toBe(404);
    session.userId = "alice";
    expect((await del()).status).toBe(200);
    expect(db.attachments).toHaveLength(0);
    expect(await readdir(dir)).toEqual([]);
  });
});
