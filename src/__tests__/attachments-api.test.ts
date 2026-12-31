// @vitest-environment node
// Uploading and downloading an encrypted file. The routes run over the real rbac.ts and direct.ts, an in-memory database and a
// real temporary folder for the bytes: who may put a file in a channel or a conversation, what the server takes
// (the size cap, the buckets) and what it keeps, who may read a file back, and how it is sent.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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

import { POST as UPLOAD_TO_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/attachments/route";
import { POST as UPLOAD_TO_CONVERSATION } from "@/app/api/conversations/[id]/attachments/route";
import { DELETE as TAKE_BACK, GET as DOWNLOAD } from "@/app/api/attachments/[id]/route";
import { MAX_PENDING_PER_USER } from "@/lib/attachments";
import { encryptedFileSize, MAX_ENCRYPTED_FILE_BYTES } from "@/lib/e2ee-server/files";
import { storedPath } from "@/lib/uploads";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
/** A stored file as the server sees one: bytes of exactly the smallest bucket. It starts as a picture does, which nothing may act on. */
const FILE = new Uint8Array(encryptedFileSize(1)).fill(7);
FILE.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);

let dir: string;
const savedDir = process.env.UPLOADS_DIR;
const savedFlag = process.env.E2EE_ENABLED;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-api-"));
  process.env.UPLOADS_DIR = dir;
  process.env.E2EE_ENABLED = "true";
  vi.clearAllMocks();
  db.reset();
  for (const [id, name] of [
    ["alice", "Alice"],
    ["bob", "Bob"],
    ["carol", "Carol"],
    ["dave", "Dave"],
  ] as const) {
    db.addUser(id, name);
  }
  // s1: alice owns it, bob is a guest; carol is in no server. s2 is restricted: dave is a guest and may read, not post.
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.addChannel("c1b", "s1");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s1", "GUEST");
  db.addServer("s2", "alice", true);
  db.addChannel("c2", "s2");
  db.join("alice", "s2", "OWNER");
  db.join("dave", "s2", "GUEST");
  db.addConversation("conv1", "alice", "bob");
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

function uploadRequest(body: BodyInit | null, query = "name=photo.png", headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost/api/upload?${query}`, {
    method: "POST",
    body,
    headers: { "content-type": "image/png", ...headers },
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
}
const toChannel = (body: BodyInit | null, query?: string, headers?: Record<string, string>, server = "s1", channel = "c1") =>
  UPLOAD_TO_CHANNEL(uploadRequest(body, query, headers), ctx({ id: server, channelId: channel }));
const toConversation = (body: BodyInit | null, id = "conv1", query?: string) =>
  UPLOAD_TO_CONVERSATION(uploadRequest(body, query), ctx({ id }));

const download = (id: string, query = "", headers: Record<string, string> = {}) =>
  DOWNLOAD(new NextRequest(`http://localhost/api/attachments/${id}${query}`, { headers }), ctx({ id }));

/** A file as an upload leaves it, with its bytes on disk, for the download tests. */
async function seed(row: Record<string, unknown>, bytes: Uint8Array = FILE) {
  const id = (row.id as string) ?? crypto.randomUUID();
  db.addAttachment({ id, size: bytes.length, uploaderId: "alice", ...row });
  await writeFile(storedPath(id), bytes);
  return id;
}

/** The uploader said that the message naming the file was stored. */
const markSent = (id: string) => void (db.attachments.find((a) => a.id === id)!.e2eeSentAt = new Date());

describe("uploading to a channel", () => {
  it("stores the bytes under a random id, answers with the id and the size, and keeps nothing of the name or the type a caller sends", async () => {
    const res = await toChannel(FILE, `name=${encodeURIComponent("../../etc/secret-plans.png")}`, { "content-type": "image/png" });
    expect(res.status).toBe(201);
    const { attachment } = await res.json();
    expect(attachment).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), size: FILE.length });
    expect(await readdir(dir)).toEqual([attachment.id]);
    expect([...new Uint8Array(await readFile(join(dir, attachment.id)))]).toEqual([...FILE]);
    expect(db.attachments[0]).toMatchObject({ id: attachment.id, uploaderId: "alice", channelId: "c1", conversationId: null, e2ee: true, e2eeSentAt: null });
    expect(JSON.stringify(db.attachments)).not.toMatch(/secret-plans|image|png/);
  });

  it("refuses a body that is not the size of a bucket, so a readable file is not stored by chance", async () => {
    const res = await toChannel(new TextEncoder().encode("hello, this is readable"));
    expect(res.status).toBe(400);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);
  });

  it("answers 404 while the encryption is off, in a channel and in a conversation, and stores nothing", async () => {
    delete process.env.E2EE_ENABLED;
    expect((await toChannel(FILE)).status).toBe(404);
    expect((await toConversation(FILE)).status).toBe(404);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);
  });

  it("takes a file of exactly the last bucket", async () => {
    const res = await toChannel(new Uint8Array(MAX_ENCRYPTED_FILE_BYTES).fill(0x61));
    expect(res.status).toBe(201);
    expect((await res.json()).attachment.size).toBe(MAX_ENCRYPTED_FILE_BYTES);
  });

  it("refuses a body that declares more than the last bucket without reading any of it", async () => {
    let pulled = 0;
    // A high-water mark of 0: the stream reads ahead of nobody, so every pull is the route asking for bytes
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024));
        },
      },
      { highWaterMark: 0 },
    );
    const res = await toChannel(body, "name=huge.bin", { "content-length": String(MAX_ENCRYPTED_FILE_BYTES + 1) });
    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe("The file is larger than 25 MB");
    expect(pulled).toBe(0);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);
  });

  it("stops a body that declares nothing, or lies, at the last bucket and keeps nothing of it", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    let pulled = 0;
    // No Content-Length (chunked), and it would never end
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(chunk);
      },
    });
    const res = await toChannel(endless, "name=endless.bin");
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(MAX_ENCRYPTED_FILE_BYTES / chunk.length + 20);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);

    // A small declared length over a body that is larger
    const lying = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 30; i++) controller.enqueue(chunk);
        controller.close();
      },
    });
    const second = await toChannel(lying, "name=lie.bin", { "content-length": "100" });
    expect(second.status).toBe(413);
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses an empty file", async () => {
    expect((await toChannel(new Uint8Array(0))).status).toBe(400);
    expect((await toChannel(null)).status).toBe(400);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);
  });

  it("removes the file when its row cannot be written", async () => {
    db.prisma.attachment.create.mockRejectedValueOnce(new Error("database down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await toChannel(FILE);
    expect(res.status).toBe(500);
    expect(await readdir(dir)).toEqual([]);
  });

  it("answers 429 when 20 files are already waiting to be sent, and counts only the person's own", async () => {
    for (let i = 0; i < MAX_PENDING_PER_USER; i++) await seed({ uploaderId: "alice", channelId: "c1" });
    const res = await toChannel(FILE);
    expect(res.status).toBe(429);
    // Bob has none waiting; and a sent file is not waiting
    session.userId = "bob";
    expect((await toChannel(FILE)).status).toBe(201);
  });

  it("removes the uploads nobody sent after a day, with their files, and leaves the rest", async () => {
    const day = 24 * 60 * 60 * 1000;
    const old = await seed({ createdAt: new Date(Date.now() - day - 60_000), channelId: "c1" });
    const fresh = await seed({ createdAt: new Date(Date.now() - day + 60_000), channelId: "c1" });
    const sentLongAgo = await seed({ createdAt: new Date(Date.now() - 30 * day) });
    markSent(sentLongAgo);

    expect((await toChannel(FILE)).status).toBe(201);

    expect(db.attachments.map((a) => a.id)).not.toContain(old);
    expect(await readdir(dir)).not.toContain(old);
    expect(db.attachments.map((a) => a.id)).toEqual(expect.arrayContaining([fresh, sentLongAgo]));
    expect(await readdir(dir)).toEqual(expect.arrayContaining([fresh, sentLongAgo]));
  });

  it("does not count a stale upload against the limit it is about to remove", async () => {
    const day = 24 * 60 * 60 * 1000;
    for (let i = 0; i < MAX_PENDING_PER_USER; i++) await seed({ createdAt: new Date(Date.now() - 2 * day), channelId: "c1" });
    expect((await toChannel(FILE)).status).toBe(201);
  });

  describe("who may", () => {
    it("is refused for a person who is not in the server, and nothing is stored", async () => {
      session.userId = "carol";
      expect((await toChannel(FILE)).status).toBe(403);
      expect(await readdir(dir)).toEqual([]);
      expect(db.attachments).toHaveLength(0);
    });

    it("is refused for a guest of a restricted server, who may read and not post", async () => {
      session.userId = "dave";
      const res = await toChannel(FILE, undefined, undefined, "s2", "c2");
      expect(res.status).toBe(403);
      expect(db.attachments).toHaveLength(0);
    });

    it("answers 404 for a channel that does not exist, and for one of another server", async () => {
      expect((await toChannel(FILE, undefined, undefined, "s1", "nope")).status).toBe(404);
      // c2 is in s2; alice is a member of both, but the pair does not match
      expect((await toChannel(FILE, undefined, undefined, "s1", "c2")).status).toBe(404);
      expect(db.attachments).toHaveLength(0);
    });

    it("answers 401 with no session", async () => {
      session.userId = null;
      expect((await toChannel(FILE)).status).toBe(401);
    });

    it("lets a guest of an open server upload", async () => {
      session.userId = "bob";
      expect((await toChannel(FILE)).status).toBe(201);
    });
  });
});

describe("uploading to a conversation", () => {
  it("refuses a file for a conversation that has no encrypted group: nothing would carry its name and its key", async () => {
    db.e2eeDirects.length = 0;
    const res = await toConversation(FILE);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "end_to_end_required" });
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);
  });

  it("takes a file from a participant who shares a server with the other", async () => {
    session.userId = "bob";
    const res = await toConversation(FILE);
    expect(res.status).toBe(201);
    const { attachment } = await res.json();
    expect(db.attachments[0]).toMatchObject({ id: attachment.id, uploaderId: "bob", conversationId: "conv1", channelId: null });
    expect(await readdir(dir)).toEqual([attachment.id]);
  });

  it("answers 404 for a person who is not in the conversation, as for one that does not exist", async () => {
    session.userId = "carol";
    expect((await toConversation(FILE)).status).toBe(404);
    session.userId = "alice";
    expect((await toConversation(FILE, "nope")).status).toBe(404);
    expect(db.attachments).toHaveLength(0);
  });

  it("is refused once the two share no server", async () => {
    db.members.splice(db.members.findIndex((m) => m.userId === "bob"), 1);
    expect((await toConversation(FILE)).status).toBe(403);
    expect(db.attachments).toHaveLength(0);
  });

  it("answers 413 for a body over the last bucket here too", async () => {
    const res = await toConversation(new Uint8Array(0), "conv1");
    expect(res.status).toBe(400);
    const big = await UPLOAD_TO_CONVERSATION(uploadRequest(FILE, "name=x.png", { "content-length": String(MAX_ENCRYPTED_FILE_BYTES + 1) }), ctx({ id: "conv1" }));
    expect(big.status).toBe(413);
  });
});

describe("downloading", () => {
  it("sends the ciphertext as a download that a browser saves and never runs, from a route that asks every time", async () => {
    const id = await seed({ channelId: "c1" });
    markSent(id);
    session.userId = "bob";

    for (const query of ["", "?download=1"]) {
      const res = await download(id, query);
      expect(res.status).toBe(200);
      expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...FILE]);
      // It starts as a picture does, and is not sent as one
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition")).toBe('attachment; filename="encrypted"');
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-length")).toBe(String(FILE.length));
      expect(res.headers.get("cache-control")).toBe("private, no-cache");
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    }
  });

  it("gives a row that is not marked as ciphertext to its uploader and to nobody else", async () => {
    const id = await seed({ channelId: "c1", e2ee: false });
    markSent(id);
    expect((await download(id)).status).toBe(200);
    session.userId = "bob";
    expect((await download(id)).status).toBe(404);
  });

  it("asks again on every request: a person who has left the server can no longer read what they could", async () => {
    const id = await seed({ channelId: "c1" });
    markSent(id);
    session.userId = "bob";
    expect((await download(id)).status).toBe(200);

    db.members.splice(db.members.findIndex((m) => m.userId === "bob" && m.serverId === "s1"), 1);
    expect((await download(id)).status).toBe(404);
  });

  it("answers a person who may not read it exactly as it answers an id that does not exist", async () => {
    const id = await seed({ channelId: "c1" });
    markSent(id);
    session.userId = "carol";

    const hidden = await download(id);
    const missing = await download(crypto.randomUUID());
    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await hidden.json()).toEqual(await missing.json());
    expect([...hidden.headers].map(([k]) => k).sort()).toEqual([...missing.headers].map(([k]) => k).sort());
  });

  it("answers 404 for an id that is not an id, so no path is ever built from it", async () => {
    for (const bad of ["..", "..%2F..%2Fetc%2Fpasswd", "not-an-id", ".incoming-x"]) {
      expect((await download(bad)).status).toBe(404);
    }
  });

  it("answers 401 with no session", async () => {
    const id = await seed({ channelId: "c1" });
    markSent(id);
    session.userId = null;
    expect((await download(id)).status).toBe(401);
  });

  it("is not a public path: nothing but this route serves the folder", async () => {
    const id = await seed({ channelId: "c1" });
    markSent(id);
    // The folder is under the temporary directory or UPLOADS_DIR, never under public/
    expect(storedPath(id).includes(`${join("public")}`)).toBe(false);
  });

  it("answers 304, without the bytes, to a browser that holds the file, and only after the check has passed", async () => {
    const id = await seed({ channelId: "c1" });
    markSent(id);
    const first = await download(id);
    const etag = first.headers.get("etag")!;
    expect(etag).toBe(`"${id}"`);

    const again = await download(id, "", { "if-none-match": etag });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    expect(again.headers.get("cache-control")).toBe("private, no-cache");

    // The same validator from a person who may not read it is still a 404
    session.userId = "carol";
    expect((await download(id, "", { "if-none-match": etag })).status).toBe(404);
  });

  it("answers 404 when the row is there and the file is not, and says so in the log", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await seed({ channelId: "c1" });
    markSent(id);
    await rm(storedPath(id));
    expect((await download(id)).status).toBe(404);
    expect(error).toHaveBeenCalled();
  });

  describe("a file waiting in a composer", () => {
    it("is the uploader's alone, even from a member of the same server", async () => {
      const id = await seed({ channelId: "c1", uploaderId: "alice" });
      expect((await download(id)).status).toBe(200);
      session.userId = "bob";
      expect((await download(id)).status).toBe(404);
    });

    it("can be taken back by the uploader, which removes the row and the file", async () => {
      const id = await seed({ channelId: "c1", uploaderId: "alice" });
      const res = await TAKE_BACK(new NextRequest(`http://localhost/api/attachments/${id}`, { method: "DELETE" }), ctx({ id }));
      expect(res.status).toBe(200);
      expect(db.attachments).toHaveLength(0);
      expect(await readdir(dir)).toEqual([]);
    });

    it("cannot be taken back by anyone else, sent or not, and an id that is no id is nobody's", async () => {
      const waiting = await seed({ channelId: "c1", uploaderId: "alice" });
      const sent = await seed({ channelId: "c1", uploaderId: "alice" });
      markSent(sent);
      const takeBack = async (id: string) => (await TAKE_BACK(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id }))).status;
      session.userId = "bob";
      expect(await takeBack(waiting)).toBe(404);
      expect(await takeBack(sent)).toBe(404);
      expect(db.attachments).toHaveLength(2);
      session.userId = "alice";
      expect(await takeBack("../x")).toBe(404);
      expect(await readdir(dir)).toEqual(expect.arrayContaining([waiting, sent]));
    });
  });

  describe("in a conversation", () => {
    it("is readable by the two participants and by nobody else, a member of a shared server included", async () => {
      const id = await seed({ conversationId: "conv1", uploaderId: "alice" });
      markSent(id);

      for (const [userId, status] of [["alice", 200], ["bob", 200], ["carol", 404], ["dave", 404]] as const) {
        session.userId = userId;
        expect((await download(id)).status, userId).toBe(status);
      }
    });

    it("stays readable by both after they stop sharing a server, as the history does", async () => {
      const id = await seed({ conversationId: "conv1", uploaderId: "alice" });
      markSent(id);
      db.members.splice(db.members.findIndex((m) => m.userId === "bob"), 1);
      session.userId = "bob";
      expect((await download(id)).status).toBe(200);
    });
  });
});
