// @vitest-environment node
// Uploading and downloading a file. The routes run over the real rbac.ts and direct.ts, an in-memory database and a
// real temporary folder for the bytes: who may put a file in a channel or a conversation, what the server makes of
// the bytes (the type, the size cap, the name), who may read a file back, and how it is sent.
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
import { MAX_FILE_BYTES, MAX_PENDING_PER_USER } from "@/lib/attachments";
import { storedPath } from "@/lib/uploads";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const text = (value: string) => new TextEncoder().encode(value);

let dir: string;
const savedDir = process.env.UPLOADS_DIR;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-api-"));
  process.env.UPLOADS_DIR = dir;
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
  session.userId = "alice";
});

afterEach(async () => {
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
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
async function seed(row: Record<string, unknown>, bytes: Uint8Array = PNG) {
  const id = (row.id as string) ?? crypto.randomUUID();
  db.addAttachment({ id, fileName: "photo.png", contentType: "image/png", size: bytes.length, uploaderId: "alice", ...row });
  await writeFile(storedPath(id), bytes);
  return id;
}

/** A channel message of alice's in c1 that carries the file. */
function onChannelMessage(fileId: string, messageId = `msg-${fileId}`) {
  db.messages.push({
    id: messageId,
    clientId: crypto.randomUUID(),
    content: "",
    status: "SENT",
    sentAt: new Date(),
    sequence: 1,
    createdAt: new Date(),
    memberId: "member-alice-s1",
    serverId: "s1",
    channelId: "c1",
    replyToId: null,
    replyToDeleted: false,
    editedAt: null,
  });
  const file = db.attachments.find((a) => a.id === fileId)!;
  file.messageId = messageId;
  file.channelId = "c1";
  return messageId;
}

describe("uploading to a channel", () => {
  it("stores the bytes under a random id and answers with the id, the cleaned name, the type found and the size", async () => {
    const res = await toChannel(PNG, "name=semester%20foto.png");
    expect(res.status).toBe(201);
    const { attachment } = await res.json();
    expect(attachment).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: "semester foto.png", type: "image/png", size: PNG.length });
    expect(Object.keys(attachment).sort()).toEqual(["id", "name", "size", "type"]);

    // The file is the only thing in the folder, and its name is the id: nothing a person typed
    expect(await readdir(dir)).toEqual([attachment.id]);
    expect([...(await readFile(join(dir, attachment.id)))]).toEqual([...PNG]);

    // The row is the uploader's, in this channel, on no message yet
    expect(db.attachments).toHaveLength(1);
    expect(db.attachments[0]).toMatchObject({ id: attachment.id, uploaderId: "alice", channelId: "c1", conversationId: null, messageId: null, directMessageId: null });
  });

  it("finds the type from the bytes and ignores the type the client sent", async () => {
    // A page of script that claims to be a picture, under a picture's name
    const page = await (await toChannel(text("<html><script>fetch('/api/user/export')</script></html>"), "name=cat.png", { "content-type": "image/png" })).json();
    expect(page.attachment.type).toBe("text/html");
    const svg = await (await toChannel(text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), "name=logo.png", { "content-type": "image/png" })).json();
    expect(svg.attachment.type).toBe("image/svg+xml");
    // And a real picture that claims to be something else is still a picture
    const png = await (await toChannel(PNG, "name=data.txt", { "content-type": "text/plain" })).json();
    expect(png.attachment.type).toBe("image/png");
    // The same for a file nobody can name
    const blob = await (await toChannel(Uint8Array.from([1, 2, 3, 4, 0, 0]), "name=x", { "content-type": "image/jpeg" })).json();
    expect(blob.attachment.type).toBe("application/octet-stream");
  });

  it("cleans the name it is given and never uses it as a path", async () => {
    const res = await toChannel(PNG, `name=${encodeURIComponent("../../etc/passwd")}`);
    expect((await res.json()).attachment.name).toBe("passwd");
    expect((await (await toChannel(PNG, "")).json()).attachment.name).toBe("file");
    expect((await (await toChannel(PNG, `name=${encodeURIComponent("a‮gpj.exe")}`)).json()).attachment.name).not.toMatch(/‮/);
    // Three files, three stored names that are ids; no directory was made
    const stored = await readdir(dir);
    expect(stored).toHaveLength(3);
    for (const name of stored) expect(name).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("takes a file of exactly 25 MB", async () => {
    const body = new Uint8Array(MAX_FILE_BYTES).fill(0x61);
    const res = await toChannel(body, "name=big.txt");
    expect(res.status).toBe(201);
    expect((await res.json()).attachment).toMatchObject({ size: MAX_FILE_BYTES, type: "text/plain" });
  });

  it("refuses a body that declares more than 25 MB without reading any of it", async () => {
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
    const res = await toChannel(body, "name=huge.bin", { "content-length": String(MAX_FILE_BYTES + 1) });
    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe("The file is larger than 25 MB");
    expect(pulled).toBe(0);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);
  });

  it("stops a body that declares nothing, or lies, at 25 MB and keeps nothing of it", async () => {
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
    expect(pulled).toBeLessThan(MAX_FILE_BYTES / chunk.length + 20);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(0);

    // A small declared length over a body that is larger
    const lying = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 26; i++) controller.enqueue(chunk);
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
    const res = await toChannel(PNG);
    expect(res.status).toBe(500);
    expect(await readdir(dir)).toEqual([]);
  });

  it("answers 429 when 20 files are already waiting to be sent, and counts only the person's own", async () => {
    for (let i = 0; i < MAX_PENDING_PER_USER; i++) await seed({ uploaderId: "alice", channelId: "c1" });
    const res = await toChannel(PNG);
    expect(res.status).toBe(429);
    // Bob has none waiting; and a sent file is not waiting
    session.userId = "bob";
    expect((await toChannel(PNG)).status).toBe(201);
  });

  it("removes the uploads nobody sent after a day, with their files, and leaves the rest", async () => {
    const day = 24 * 60 * 60 * 1000;
    const old = await seed({ createdAt: new Date(Date.now() - day - 60_000), channelId: "c1" });
    const fresh = await seed({ createdAt: new Date(Date.now() - day + 60_000), channelId: "c1" });
    const sentLongAgo = await seed({ createdAt: new Date(Date.now() - 30 * day) });
    onChannelMessage(sentLongAgo);

    expect((await toChannel(PNG)).status).toBe(201);

    expect(db.attachments.map((a) => a.id)).not.toContain(old);
    expect(await readdir(dir)).not.toContain(old);
    expect(db.attachments.map((a) => a.id)).toEqual(expect.arrayContaining([fresh, sentLongAgo]));
    expect(await readdir(dir)).toEqual(expect.arrayContaining([fresh, sentLongAgo]));
  });

  it("does not count a stale upload against the limit it is about to remove", async () => {
    const day = 24 * 60 * 60 * 1000;
    for (let i = 0; i < MAX_PENDING_PER_USER; i++) await seed({ createdAt: new Date(Date.now() - 2 * day), channelId: "c1" });
    expect((await toChannel(PNG)).status).toBe(201);
  });

  describe("who may", () => {
    it("is refused for a person who is not in the server, and nothing is stored", async () => {
      session.userId = "carol";
      expect((await toChannel(PNG)).status).toBe(403);
      expect(await readdir(dir)).toEqual([]);
      expect(db.attachments).toHaveLength(0);
    });

    it("is refused for a guest of a restricted server, who may read and not post", async () => {
      session.userId = "dave";
      const res = await toChannel(PNG, undefined, undefined, "s2", "c2");
      expect(res.status).toBe(403);
      expect(db.attachments).toHaveLength(0);
    });

    it("answers 404 for a channel that does not exist, and for one of another server", async () => {
      expect((await toChannel(PNG, undefined, undefined, "s1", "nope")).status).toBe(404);
      // c2 is in s2; alice is a member of both, but the pair does not match
      expect((await toChannel(PNG, undefined, undefined, "s1", "c2")).status).toBe(404);
      expect(db.attachments).toHaveLength(0);
    });

    it("answers 401 with no session", async () => {
      session.userId = null;
      expect((await toChannel(PNG)).status).toBe(401);
    });

    it("lets a guest of an open server upload", async () => {
      session.userId = "bob";
      expect((await toChannel(PNG)).status).toBe(201);
    });
  });
});

describe("uploading to a conversation", () => {
  it("takes a file from a participant who shares a server with the other", async () => {
    session.userId = "bob";
    const res = await toConversation(PNG);
    expect(res.status).toBe(201);
    const { attachment } = await res.json();
    expect(db.attachments[0]).toMatchObject({ id: attachment.id, uploaderId: "bob", conversationId: "conv1", channelId: null, messageId: null });
    expect(await readdir(dir)).toEqual([attachment.id]);
  });

  it("answers 404 for a person who is not in the conversation, as for one that does not exist", async () => {
    session.userId = "carol";
    expect((await toConversation(PNG)).status).toBe(404);
    session.userId = "alice";
    expect((await toConversation(PNG, "nope")).status).toBe(404);
    expect(db.attachments).toHaveLength(0);
  });

  it("is refused once the two share no server", async () => {
    db.members.splice(db.members.findIndex((m) => m.userId === "bob"), 1);
    expect((await toConversation(PNG)).status).toBe(403);
    expect(db.attachments).toHaveLength(0);
  });

  it("answers 413 for a body over 25 MB here too", async () => {
    const res = await toConversation(new Uint8Array(0), "conv1");
    expect(res.status).toBe(400);
    const big = await UPLOAD_TO_CONVERSATION(uploadRequest(PNG, "name=x.png", { "content-length": String(MAX_FILE_BYTES + 1) }), ctx({ id: "conv1" }));
    expect(big.status).toBe(413);
  });
});

describe("downloading", () => {
  it("sends a picture inline with its own type, from a route that asks every time", async () => {
    const id = await seed({ channelId: "c1" });
    onChannelMessage(id);
    session.userId = "bob";

    const res = await download(id);
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...PNG]);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toBe(`inline; filename="photo.png"; filename*=UTF-8''photo.png`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-length")).toBe(String(PNG.length));
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("asks again on every request: a person who has left the server can no longer read what they could", async () => {
    const id = await seed({ channelId: "c1" });
    onChannelMessage(id);
    session.userId = "bob";
    expect((await download(id)).status).toBe(200);

    db.members.splice(db.members.findIndex((m) => m.userId === "bob" && m.serverId === "s1"), 1);
    expect((await download(id)).status).toBe(404);
  });

  it("answers a person who may not read it exactly as it answers an id that does not exist", async () => {
    const id = await seed({ channelId: "c1" });
    onChannelMessage(id);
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
    onChannelMessage(id);
    session.userId = null;
    expect((await download(id)).status).toBe(401);
  });

  it("is not a public path: nothing but this route serves the folder", async () => {
    const id = await seed({ channelId: "c1" });
    onChannelMessage(id);
    // The folder is under the temporary directory or UPLOADS_DIR, never under public/
    expect(storedPath(id).includes(`${join("public")}`)).toBe(false);
  });

  it.each([
    ["an SVG with a script", text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), "image/svg+xml"],
    ["an HTML page", text("<!doctype html><script>alert(1)</script>"), "text/html"],
    ["a PDF", text("%PDF-1.7\n%âã"), "application/pdf"],
    ["a file nothing recognised", Uint8Array.from([1, 2, 3, 4, 5, 0]), "application/octet-stream"],
    ["a text file", text("hello"), "text/plain"],
  ])("sends %s as a download that a browser saves and never runs", async (_label, bytes, sniffed) => {
    const id = await seed({ channelId: "c1", fileName: "bilaga.svg", contentType: sniffed, size: bytes.length }, bytes);
    onChannelMessage(id);

    const res = await download(id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; /);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...bytes]);
  });

  it("sends a picture as a download when asked, with the picture's own type", async () => {
    const id = await seed({ channelId: "c1" });
    onChannelMessage(id);
    const res = await download(id, "?download=1");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="photo.png"/);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("sends the file's name cleaned: a row with a path and a line break in it cannot end the header early", async () => {
    const id = await seed({ channelId: "c1", fileName: '../../x"; y.png\r\nSet-Cookie: a=b' });
    onChannelMessage(id);
    const res = await download(id);
    const disposition = res.headers.get("content-disposition")!;
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(disposition).not.toContain("../");
  });

  it("answers 304, without the bytes, to a browser that holds the file, and only after the check has passed", async () => {
    const id = await seed({ channelId: "c1" });
    onChannelMessage(id);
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
    onChannelMessage(id);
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

    it("cannot be taken back by anyone else, and a sent file cannot be taken back at all", async () => {
      const waiting = await seed({ channelId: "c1", uploaderId: "alice" });
      session.userId = "bob";
      expect((await TAKE_BACK(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: waiting }))).status).toBe(404);
      expect(db.attachments).toHaveLength(1);

      session.userId = "alice";
      const sent = await seed({ channelId: "c1", uploaderId: "alice" });
      onChannelMessage(sent);
      expect((await TAKE_BACK(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: sent }))).status).toBe(404);
      expect((await TAKE_BACK(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: "../x" }))).status).toBe(404);
      expect(await readdir(dir)).toEqual(expect.arrayContaining([waiting, sent]));
      expect(db.attachments).toHaveLength(2);
    });
  });

  describe("in a conversation", () => {
    async function onDirectMessage(fileId: string) {
      db.directMessages.push({
        id: `dm-${fileId}`,
        clientId: crypto.randomUUID(),
        content: "",
        sentAt: new Date(),
        sequence: 1,
        conversationId: "conv1",
        authorId: "alice",
        createdAt: new Date(),
        editedAt: null,
      });
      const file = db.attachments.find((a) => a.id === fileId)!;
      file.directMessageId = `dm-${fileId}`;
      file.conversationId = "conv1";
      file.channelId = null;
    }

    it("is readable by the two participants and by nobody else, a member of a shared server included", async () => {
      const id = await seed({ conversationId: "conv1", uploaderId: "alice" });
      await onDirectMessage(id);

      for (const [userId, status] of [["alice", 200], ["bob", 200], ["carol", 404], ["dave", 404]] as const) {
        session.userId = userId;
        expect((await download(id)).status, userId).toBe(status);
      }
    });

    it("stays readable by both after they stop sharing a server, as the history does", async () => {
      const id = await seed({ conversationId: "conv1", uploaderId: "alice" });
      await onDirectMessage(id);
      db.members.splice(db.members.findIndex((m) => m.userId === "bob"), 1);
      session.userId = "bob";
      expect((await download(id)).status).toBe(200);
    });
  });
});
