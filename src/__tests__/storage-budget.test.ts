// @vitest-environment node
// How much a person and a server may store, and the floor of free disk under which uploads stop. The routes run over
// the in-memory database and a real temporary folder, as in attachments-api.test.ts; the free space of the disk is
// made up by a stand-in for statfs, since a test cannot fill a disk.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session, disk } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  return { db: createFakeFilesDb(), session: { userId: null as string | null }, disk: { free: null as number | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
// Without a made-up number the real disk answers
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    statfs: async (path: string) => {
      if (disk.free === null) return real.statfs(path);
      return { bavail: disk.free, bsize: 1 };
    },
  };
});

import { POST as UPLOAD_TO_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/attachments/route";
import { POST as UPLOAD_TO_CONVERSATION } from "@/app/api/conversations/[id]/attachments/route";
import { DELETE as TAKE_BACK } from "@/app/api/attachments/[id]/route";
import { GET as LIST_CHANNELS } from "@/app/api/servers/[id]/channels/route";
import { MAX_BYTES_IN_ALL, MAX_BYTES_PER_SERVER, MAX_BYTES_PER_USER, MIN_FREE_DISK_BYTES } from "@/lib/attachments";
import { encryptedFileSize, MAX_ENCRYPTED_FILE_BYTES } from "@/lib/e2ee-server/files";
import { resetLimits } from "@/lib/limits";
import { DISK_ALMOST_FULL, FILES_FULL, SERVER_BUDGET_REACHED, storageUsed, USER_BUDGET_REACHED } from "@/lib/storage-budget";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
/** Bytes of exactly the smallest bucket, as an encrypted file is. */
const FILE = new Uint8Array(encryptedFileSize(1)).fill(7);

let dir: string;
const savedDir = process.env.UPLOADS_DIR;
const savedFlag = process.env.E2EE_ENABLED;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-budget-"));
  process.env.UPLOADS_DIR = dir;
  process.env.E2EE_ENABLED = "true";
  disk.free = null;
  vi.clearAllMocks();
  resetLimits();
  db.reset();
  for (const [id, name] of [
    ["alice", "Alice"],
    ["bob", "Bob"],
  ] as const) {
    db.addUser(id, name);
  }
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s1", "GUEST");
  db.addServer("s2", "alice");
  db.addChannel("c2", "s2");
  db.join("alice", "s2", "OWNER");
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

const request = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/upload?name=photo.png", { method: "POST", body, headers } as RequestInit);
const toChannel = (body: BodyInit | null = FILE, headers?: Record<string, string>, server = "s1", channel = "c1") =>
  UPLOAD_TO_CHANNEL(request(body, headers), ctx({ id: server, channelId: channel }));
const toConversation = (body: BodyInit | null = FILE) => UPLOAD_TO_CONVERSATION(request(body), ctx({ id: "conv1" }));

/** A file on the books with no bytes on disk: the budgets count rows. */
function book(row: Record<string, unknown>) {
  const id = (row.id as string) ?? crypto.randomUUID();
  db.addAttachment({ id, size: 1, uploaderId: "alice", channelId: "c1", e2eeSentAt: new Date(), ...row });
  return id;
}

describe("the budget of one person", () => {
  it("is named, and holds a few files of the largest size", () => {
    expect(MAX_BYTES_PER_USER).toBeGreaterThanOrEqual(MAX_ENCRYPTED_FILE_BYTES);
    expect(MAX_BYTES_PER_SERVER).toBeGreaterThan(MAX_BYTES_PER_USER);
  });

  it("answers 413 with a JSON error for a person at their budget, and stores nothing", async () => {
    book({ size: MAX_BYTES_PER_USER });
    const res = await toChannel();
    expect(res.status).toBe(413);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect((await res.json()).error).toBe(USER_BUDGET_REACHED);
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(1);
  });

  it("counts the files in conversations and in every server together, and only the person's own", async () => {
    book({ size: MAX_BYTES_PER_USER - 2 * FILE.length, channelId: "c2" });
    expect((await toChannel()).status).toBe(201);
    book({ size: MAX_BYTES_PER_USER, uploaderId: "bob" });
    expect((await toConversation()).status).toBe(201);
    expect(await storageUsed("alice", null)).toEqual({ user: MAX_BYTES_PER_USER, server: null, all: 2 * MAX_BYTES_PER_USER });
  });

  it("refuses a file that declares more than is left, before it reads a byte", async () => {
    book({ size: MAX_BYTES_PER_USER - 1000 });
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024));
        },
      },
      { highWaterMark: 0 },
    );
    const res = await toChannel(body, { "content-length": "5000" });
    expect(res.status).toBe(413);
    expect(pulled).toBe(0);
  });

  it("stops a body that declares nothing at what is left, and keeps nothing of it", async () => {
    book({ size: MAX_BYTES_PER_USER - 5000 });
    const chunk = new Uint8Array(1024).fill(0x61);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(chunk);
      },
    });
    const res = await toChannel(endless);
    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe(USER_BUDGET_REACHED);
    expect(pulled).toBeLessThan(20);
    expect(await readdir(dir)).toEqual([]);
  });

  it("takes a file that fills the budget exactly", async () => {
    book({ size: MAX_BYTES_PER_USER - FILE.length });
    expect((await toChannel()).status).toBe(201);
    expect((await toChannel()).status).toBe(413);
  });

  it("lets only one of two uploads at once into the last bytes", async () => {
    book({ size: MAX_BYTES_PER_USER - FILE.length - 4 });
    const answers = await Promise.all([toChannel(), toChannel()]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 413]);
    expect(db.attachments).toHaveLength(2);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it("keeps the file limit's own answer for a file over the last bucket when the budget has room", async () => {
    const res = await toChannel(null, { "content-length": String(MAX_ENCRYPTED_FILE_BYTES + 1) });
    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe("The file is larger than 25 MB");
  });
});

describe("the budget of one server", () => {
  it("answers 413 with a JSON error for a full server, whoever uploaded the files, and another server is not touched", async () => {
    book({ size: MAX_BYTES_PER_SERVER, uploaderId: "gone" });
    const res = await toChannel();
    expect(res.status).toBe(413);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect((await res.json()).error).toBe(SERVER_BUDGET_REACHED);
    expect(await readdir(dir)).toEqual([]);

    expect((await toChannel(FILE, undefined, "s2", "c2")).status).toBe(201);
    // A conversation belongs to no server
    expect((await toConversation()).status).toBe(201);
  });

  it("stops a body that declares nothing at what the server has left", async () => {
    book({ size: MAX_BYTES_PER_SERVER - 5000, uploaderId: "gone" });
    const chunk = new Uint8Array(1024).fill(0x61);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
    });
    const res = await toChannel(endless);
    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe(SERVER_BUDGET_REACHED);
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("the room for everybody's files together", () => {
  /** Strangers who each stay inside their own budget, in conversations of their own, until `bytes` are taken. */
  const strangers = (bytes: number) => {
    for (let i = 0, left = bytes; left > 0; i++, left -= MAX_BYTES_PER_USER) {
      book({ size: Math.min(left, MAX_BYTES_PER_USER), uploaderId: `stranger${i}`, channelId: null, conversationId: `other${i}` });
    }
  };

  it("is far under what the disk holds, and one server cannot take all of it", () => {
    expect(MAX_BYTES_IN_ALL).toBeLessThanOrEqual(2 * 1024 ** 3);
    expect(MAX_BYTES_IN_ALL).toBeGreaterThan(MAX_BYTES_PER_SERVER);
  });

  it("answers 507 in a server and in a conversation once it is full, though nobody is over a budget of their own, and stores nothing", async () => {
    strangers(MAX_BYTES_IN_ALL);
    const before = db.attachments.length;
    for (const res of [await toChannel(), await toConversation()]) {
      expect(res.status).toBe(507);
      expect((await res.json()).error).toBe(FILES_FULL);
    }
    expect(await readdir(dir)).toEqual([]);
    expect(db.attachments).toHaveLength(before);
  });

  it("stops a body that declares nothing at what is left for everybody", async () => {
    strangers(MAX_BYTES_IN_ALL - 5000);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    const res = await toChannel(endless);
    expect(res.status).toBe(507);
    expect((await res.json()).error).toBe(FILES_FULL);
    expect(pulled).toBeLessThan(20);
    expect(await readdir(dir)).toEqual([]);
  });

  it("lets only one of two people's uploads at once into the last bytes", async () => {
    strangers(MAX_BYTES_IN_ALL - FILE.length);
    const first = toChannel();
    session.userId = "bob";
    const answers = await Promise.all([first, toConversation()]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 507]);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it("holds the room of an upload that is still on its way, and gives it back when that one is broken off", async () => {
    strangers(MAX_BYTES_IN_ALL - MAX_ENCRYPTED_FILE_BYTES);
    let breakOff = () => {};
    let begun = () => {};
    const reading = new Promise<void>((resolve) => (begun = resolve));
    const slow = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          begun();
          return new Promise<void>((resolve) => {
            breakOff = () => {
              controller.error(new Error("gone"));
              resolve();
            };
          });
        },
      },
      { highWaterMark: 0 },
    );
    const first = toChannel(slow, { "content-length": String(MAX_ENCRYPTED_FILE_BYTES) }).then((r) => r.status, () => "failed");
    await reading;
    session.userId = "bob";
    expect((await toConversation()).status).toBe(507);
    vi.spyOn(console, "error").mockImplementation(() => {});
    breakOff();
    expect(await first).not.toBe(201);
    expect((await toConversation()).status).toBe(201);
  });
});

describe("giving the bytes back", () => {
  it("returns the bytes of a deleted upload to both budgets", async () => {
    const full = book({ size: MAX_BYTES_PER_USER });
    expect((await toChannel()).status).toBe(413);

    const taken = await TAKE_BACK(new NextRequest(`http://localhost/api/attachments/${full}`, { method: "DELETE" }), ctx({ id: full }));
    expect(taken.status).toBe(200);
    expect(await storageUsed("alice", "s1")).toEqual({ user: 0, server: 0, all: 0 });
    expect((await toChannel()).status).toBe(201);
  });

  it("returns the bytes of every file whose row goes, by whatever delete removed it", async () => {
    book({ size: MAX_BYTES_PER_SERVER, uploaderId: "gone" });
    expect((await toChannel()).status).toBe(413);
    db.attachments.splice(0, db.attachments.length);
    expect((await toChannel()).status).toBe(201);
  });
});

describe("a disk that is almost full", () => {
  it("answers 507 with a JSON error below the floor, reads no byte and stores nothing", async () => {
    disk.free = MIN_FREE_DISK_BYTES - 1;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++;
          controller.enqueue(FILE);
        },
      },
      { highWaterMark: 0 },
    );
    const res = await toChannel(body);
    expect(res.status).toBe(507);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect((await res.json()).error).toBe(DISK_ALMOST_FULL);
    expect(pulled).toBe(0);
    expect(db.attachments).toHaveLength(0);
    expect((await toConversation()).status).toBe(507);
  });

  it("takes the upload again once there is room, and at exactly the floor", async () => {
    disk.free = 0;
    expect((await toChannel()).status).toBe(507);
    disk.free = MIN_FREE_DISK_BYTES;
    expect((await toChannel()).status).toBe(201);
  });

  it("goes on serving the rest of the app", async () => {
    disk.free = 0;
    expect((await toChannel()).status).toBe(507);
    const res = await LIST_CHANNELS(new NextRequest("http://localhost/api/servers/s1/channels"), ctx({ id: "s1" }));
    expect(res.status).toBe(200);
  });

  it("lets the upload go on when the disk cannot be asked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.UPLOADS_DIR = join(dir, "a-file");
    await (await import("node:fs/promises")).writeFile(join(dir, "a-file"), "x");
    const res = await toChannel();
    // The folder cannot be made on a file, so the write fails as it did before; the check did not refuse
    expect(res.status).not.toBe(507);
  });
});
