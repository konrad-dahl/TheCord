// @vitest-environment node
// Every way a channel, a server or an account goes takes the encrypted files uploaded for it, and the data export lists the files
// a person uploaded.
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  return { db: createFakeFilesDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ deleteClerkUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { DELETE as DELETE_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { DELETE as DELETE_SERVER } from "@/app/api/servers/[id]/route";
import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { GET as EXPORT } from "@/app/api/user/export/route";
import { storedPath } from "@/lib/uploads";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const BYTES = Uint8Array.from([1, 2, 3, 4]);

let dir: string;
const savedDir = process.env.UPLOADS_DIR;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-msg-"));
  process.env.UPLOADS_DIR = dir;
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  db.reset();
  for (const [id, name] of [
    ["alice", "Alice"],
    ["bob", "Bob"],
    ["carol", "Carol"],
  ] as const) {
    db.addUser(id, name);
  }
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.addChannel("c1b", "s1");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s1", "GUEST");
  db.addServer("s2", "carol");
  db.addChannel("c2", "s2");
  db.join("carol", "s2", "OWNER");
  db.join("alice", "s2", "GUEST");
  db.addConversation("conv1", "alice", "bob");
  session.userId = "alice";
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

/** A file uploaded, bytes on disk; `sent` when the message naming it was stored. */
async function uploaded(uploaderId: string, place: { channelId: string } | { conversationId: string }, sent = true) {
  const id = crypto.randomUUID();
  db.addAttachment({ id, size: BYTES.length, uploaderId, e2eeSentAt: sent ? new Date() : null, ...place });
  await writeFile(storedPath(id), BYTES);
  return id;
}
const stored = async () => (await readdir(dir)).sort();

describe("when the files go", () => {
  it("takes every file of a channel that is deleted, sent or waiting, and no other channel's", async () => {
    await uploaded("alice", { channelId: "c1" });
    await uploaded("bob", { channelId: "c1" }, false);
    const other = await uploaded("alice", { channelId: "c1b" });

    const res = await DELETE_CHANNEL(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: "s1", channelId: "c1" }));
    expect(res.status).toBe(200);
    expect(await stored()).toEqual([other]);
    expect(db.attachments.map((f) => f.id)).toEqual([other]);
  });

  it("takes every file of a server that is deleted, and none of another server", async () => {
    await uploaded("alice", { channelId: "c1" });
    await uploaded("bob", { channelId: "c1b" });
    await uploaded("alice", { channelId: "c1" }, false);
    const elsewhere = await uploaded("carol", { channelId: "c2" });

    const res = await DELETE_SERVER(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: "s1" }));
    expect(res.status).toBe(200);
    expect(await stored()).toEqual([elsewhere]);
    expect(db.attachments.map((f) => f.id)).toEqual([elsewhere]);
  });

  it("takes every file the person uploaded with their account, wherever it went, and leaves the other person's files", async () => {
    await uploaded("bob", { channelId: "c1" });
    await uploaded("bob", { channelId: "c1" }, false);
    await uploaded("bob", { conversationId: "conv1" });
    const kept = [await uploaded("alice", { channelId: "c1" }), await uploaded("alice", { conversationId: "conv1" })].sort();

    session.userId = "bob";
    const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
    expect(res.status).toBe(200);
    expect(await stored()).toEqual(kept);
    expect(db.attachments.map((f) => f.id).sort()).toEqual(kept);
  });

  it("takes the files of a server the person owned with the account, whoever uploaded them", async () => {
    await uploaded("bob", { channelId: "c1" });
    await uploaded("alice", { channelId: "c1b" });
    const elsewhere = await uploaded("carol", { channelId: "c2" });
    // A server with other members is handed over or deleted first (account-delete-owner.test.ts): the others have left, and
    // the files they uploaded stay with the server until it goes
    db.members.splice(0, db.members.length, ...db.members.filter((m) => !(m.serverId === "s1" && m.userId !== "alice")));

    const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
    expect(res.status).toBe(200);
    expect(await stored()).toEqual([elsewhere]);
  });

  it("keeps the files when the delete of the account fails", async () => {
    const file = await uploaded("bob", { channelId: "c1" });
    session.userId = "bob";
    db.prisma.user.delete.mockRejectedValueOnce(new Error("database down"));
    const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
    expect(res.status).toBe(500);
    expect(await stored()).toEqual([file]);
  });
});

describe("GET /api/user/export", () => {
  it("lists the files the person uploaded, with where each went and a path to download it", async () => {
    const inChannel = await uploaded("alice", { channelId: "c1" });
    const inConversation = await uploaded("alice", { conversationId: "conv1" });
    const stillWaiting = await uploaded("alice", { channelId: "c1b" }, false);
    await uploaded("bob", { channelId: "c1" });

    const res = await EXPORT(new NextRequest("http://localhost/api/user/export"));
    expect(res.status).toBe(200);
    const files = Object.fromEntries((await res.json()).attachments.map((f: { id: string }) => [f.id, f]));
    expect(Object.keys(files).sort()).toEqual([inChannel, inConversation, stillWaiting].sort());
    expect(files[inChannel]).toEqual({
      id: inChannel,
      size: BYTES.length,
      uploadedAt: expect.any(String),
      sentAt: expect.any(String),
      serverId: "s1",
      serverName: "Server s1",
      channelName: "c1",
      conversationId: null,
      withName: null,
      downloadPath: `/api/attachments/${inChannel}`,
    });
    expect(files[inConversation]).toMatchObject({ conversationId: "conv1", withName: "Bob", serverId: null, channelName: null });
    expect(files[stillWaiting].sentAt).toBeNull();
  });

  it("holds no email address or stored path, and has an empty list for a person with no files", async () => {
    await uploaded("alice", { conversationId: "conv1" });
    const text = JSON.stringify(await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json());
    expect(text).not.toContain("bob@example.test");
    expect(text).not.toContain(dir);

    session.userId = "carol";
    expect((await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json()).attachments).toEqual([]);
  });
});
