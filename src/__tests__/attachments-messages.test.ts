// @vitest-environment node
// Files on messages: a message claims the files its sender uploaded, the files reach the stream and the list without
// a reload, and every way a message, a channel, a server, a conversation or an account goes takes its files with it.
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

import { GET as LIST_CHANNEL, POST as SEND_TO_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { DELETE as DELETE_CHANNEL_MESSAGE } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { DELETE as DELETE_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { DELETE as DELETE_SERVER } from "@/app/api/servers/[id]/route";
import { GET as LIST_CONVERSATION, POST as SEND_TO_CONVERSATION } from "@/app/api/conversations/[id]/messages/route";
import { DELETE as DELETE_DIRECT_MESSAGE } from "@/app/api/conversations/[id]/messages/[messageId]/route";
import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { GET as EXPORT } from "@/app/api/user/export/route";
import { GET as DOWNLOAD } from "@/app/api/attachments/[id]/route";
import { MAX_FILES_PER_MESSAGE } from "@/lib/attachments";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { storedPath } from "@/lib/uploads";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

let dir: string;
const savedDir = process.env.UPLOADS_DIR;
let channelEvents: RealtimeEvent[];
const userEvents: Record<string, DirectEvent[]> = {};
let unsubscribe: Array<() => void> = [];
let clock = 0;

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
  clock = 0;

  channelEvents = [];
  unsubscribe = [subscribe("s1", (event) => channelEvents.push(event))];
  for (const id of ["alice", "bob", "carol"]) {
    userEvents[id] = [];
    unsubscribe.push(subscribeUser(id, (event) => userEvents[id].push(event)));
  }
});

afterEach(async () => {
  unsubscribe.forEach((stop) => stop());
  vi.restoreAllMocks();
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

/** A file uploaded and waiting in a composer, bytes on disk. */
async function waiting(uploaderId: string, place: { channelId: string } | { conversationId: string }, fileName = "photo.png") {
  const id = crypto.randomUUID();
  db.addAttachment({ id, fileName, contentType: "image/png", size: PNG.length, uploaderId, ...place });
  await writeFile(storedPath(id), PNG);
  return id;
}

function sendBody(over: Record<string, unknown> = {}) {
  clock++;
  return {
    clientId: crypto.randomUUID(),
    content: "",
    sentAt: new Date().toISOString(),
    sequence: clock,
    ...over,
  };
}
const post = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sendToChannel = (body: unknown, server = "s1", channel = "c1") =>
  SEND_TO_CHANNEL(new NextRequest("http://localhost/api/m", post(body)), ctx({ id: server, channelId: channel }));
const sendToConversation = (body: unknown, id = "conv1") => SEND_TO_CONVERSATION(new NextRequest("http://localhost/api/m", post(body)), ctx({ id }));
const stored = async () => (await readdir(dir)).sort();

describe("sending a message with files", () => {
  it("puts the files on the message and answers with them, and the text may be empty", async () => {
    const a = await waiting("alice", { channelId: "c1" }, "a.png");
    const b = await waiting("alice", { channelId: "c1" }, "b.png");
    const res = await sendToChannel(sendBody({ attachmentIds: [a, b] }));
    expect(res.status).toBe(201);
    const message = await res.json();

    expect(message.content).toBe("");
    expect(message.attachments.map((f: { name: string }) => f.name)).toEqual(["a.png", "b.png"]);
    expect(message.attachments[0]).toEqual({ id: a, name: "a.png", type: "image/png", size: PNG.length });
    // Nothing of the database's own comes with the file: no uploader, no place, no stored path
    expect(JSON.stringify(message)).not.toMatch(/uploaderId|storedPath|conversationId|directMessageId/);

    expect(db.attachments.every((f) => f.messageId === message.id)).toBe(true);
  });

  it("sends the message to the live stream with its files, so no reload is needed", async () => {
    const id = await waiting("alice", { channelId: "c1" });
    const res = await sendToChannel(sendBody({ content: "Se här", attachmentIds: [id] }));
    expect(res.status).toBe(201);

    const created = channelEvents.filter((e) => e.type === "message.created");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      type: "message.created",
      message: { content: "Se här", channelId: "c1", attachments: [{ id, name: "photo.png", type: "image/png", size: PNG.length }] },
    });
  });

  it("shows the files in the message list, in order, to another member", async () => {
    const a = await waiting("alice", { channelId: "c1" }, "first.png");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const b = await waiting("alice", { channelId: "c1" }, "second.png");
    await sendToChannel(sendBody({ attachmentIds: [b, a] }));
    await sendToChannel(sendBody({ content: "bara text" }));

    session.userId = "bob";
    const res = await LIST_CHANNEL(new NextRequest("http://localhost/api/m"), ctx({ id: "s1", channelId: "c1" }));
    expect(res.status).toBe(200);
    const { messages } = await res.json();
    expect(messages).toHaveLength(2);
    const withFiles = messages.find((m: { attachments: unknown[] }) => m.attachments.length > 0);
    expect(withFiles.attachments.map((f: { id: string }) => f.id)).toEqual([a, b]);
    expect(messages.find((m: { content: string }) => m.content === "bara text").attachments).toEqual([]);
  });

  it("takes up to 5 files, and not a 6th", async () => {
    const ids = [];
    for (let i = 0; i < MAX_FILES_PER_MESSAGE + 1; i++) ids.push(await waiting("alice", { channelId: "c1" }));
    expect((await sendToChannel(sendBody({ attachmentIds: ids }))).status).toBe(400);
    expect(db.messages).toHaveLength(0);
    expect((await sendToChannel(sendBody({ attachmentIds: ids.slice(0, 5) }))).status).toBe(201);
  });

  it("counts the same id twice as one", async () => {
    const id = await waiting("alice", { channelId: "c1" });
    const res = await sendToChannel(sendBody({ attachmentIds: [id, id] }));
    expect(res.status).toBe(201);
    expect((await res.json()).attachments).toHaveLength(1);
  });

  it("refuses a message with neither text nor files, and an id that is not an id", async () => {
    expect((await sendToChannel(sendBody({ content: "   " }))).status).toBe(400);
    expect((await sendToChannel(sendBody({ attachmentIds: [] }))).status).toBe(400);
    expect((await sendToChannel(sendBody({ content: "x", attachmentIds: ["../../etc/passwd"] }))).status).toBe(400);
    expect(db.messages).toHaveLength(0);
  });

  describe("files that are not the sender's to send", () => {
    it("refuses another person's file, and the whole message with it", async () => {
      const bobs = await waiting("bob", { channelId: "c1" });
      const mine = await waiting("alice", { channelId: "c1" });
      const res = await sendToChannel(sendBody({ content: "hej", attachmentIds: [mine, bobs] }));
      expect(res.status).toBe(400);
      // Nothing was created, nothing was claimed, and nobody was told
      expect(db.messages).toHaveLength(0);
      expect(db.attachments.every((f) => f.messageId === null)).toBe(true);
      expect(channelEvents).toEqual([]);
    });

    it("refuses a file uploaded for another channel, and one that does not exist", async () => {
      const elsewhere = await waiting("alice", { channelId: "c1b" });
      expect((await sendToChannel(sendBody({ attachmentIds: [elsewhere] }))).status).toBe(400);
      expect((await sendToChannel(sendBody({ attachmentIds: [crypto.randomUUID()] }))).status).toBe(400);
      expect(db.messages).toHaveLength(0);
    });

    it("refuses a file that is already on a message: two messages cannot both have it", async () => {
      const id = await waiting("alice", { channelId: "c1" });
      expect((await sendToChannel(sendBody({ attachmentIds: [id] }))).status).toBe(201);
      expect((await sendToChannel(sendBody({ attachmentIds: [id] }))).status).toBe(400);
      expect(db.messages).toHaveLength(1);
    });

    it("refuses a file from a conversation on a channel message, and the other way round", async () => {
      const fromConversation = await waiting("alice", { conversationId: "conv1" });
      expect((await sendToChannel(sendBody({ attachmentIds: [fromConversation] }))).status).toBe(400);
      const fromChannel = await waiting("alice", { channelId: "c1" });
      expect((await sendToConversation(sendBody({ attachmentIds: [fromChannel] }))).status).toBe(400);
      expect(db.messages).toHaveLength(0);
      expect(db.directMessages).toHaveLength(0);
    });

    it("lets a person without the right to post send neither text nor files", async () => {
      db.servers.find((s) => s.id === "s1")!.isRestricted = true;
      session.userId = "bob";
      expect((await sendToChannel(sendBody({ content: "hej" }))).status).toBe(403);
    });
  });

  it("answers a retry of the same send with the same message and files, and claims nothing twice", async () => {
    const id = await waiting("alice", { channelId: "c1" });
    const body = sendBody({ attachmentIds: [id] });
    const first = await (await sendToChannel(body)).json();
    const retry = await sendToChannel(body);
    expect(retry.status).toBe(201);
    const again = await retry.json();
    expect(again.id).toBe(first.id);
    expect(again.attachments).toEqual(first.attachments);
    expect(db.messages).toHaveLength(1);
  });
});

describe("a file read back after it is sent", () => {
  it("is readable by every member of the server, and not by a person outside it", async () => {
    const id = await waiting("alice", { channelId: "c1" });
    await sendToChannel(sendBody({ attachmentIds: [id] }));
    const read = (user: string) => {
      session.userId = user;
      return DOWNLOAD(new NextRequest(`http://localhost/api/attachments/${id}`), ctx({ id }));
    };
    expect((await read("alice")).status).toBe(200);
    expect((await read("bob")).status).toBe(200);
    expect((await read("carol")).status).toBe(404);
  });
});

describe("a direct message with files", () => {
  it("is sent to the two people on their own streams with its files, and to nobody else", async () => {
    const id = await waiting("alice", { conversationId: "conv1" }, "karta.png");
    const res = await sendToConversation(sendBody({ content: "", attachmentIds: [id] }));
    expect(res.status).toBe(201);
    const message = await res.json();
    expect(message.attachments).toEqual([{ id, name: "karta.png", type: "image/png", size: PNG.length }]);

    for (const person of ["alice", "bob"]) {
      expect(userEvents[person]).toHaveLength(1);
      expect(userEvents[person][0]).toMatchObject({ type: "dm.created", message: { attachments: [{ id }] } });
    }
    expect(userEvents.carol).toEqual([]);
  });

  it("is listed with its files for the other participant, and a third person cannot list it", async () => {
    const id = await waiting("alice", { conversationId: "conv1" });
    await sendToConversation(sendBody({ attachmentIds: [id] }));

    session.userId = "bob";
    const list = await LIST_CONVERSATION(new NextRequest("http://localhost/api/m"), ctx({ id: "conv1" }));
    expect((await list.json()).messages[0].attachments).toHaveLength(1);

    session.userId = "carol";
    expect((await LIST_CONVERSATION(new NextRequest("http://localhost/api/m"), ctx({ id: "conv1" }))).status).toBe(404);
  });

  it("refuses another person's file and a sixth file, and the message is not created", async () => {
    const bobs = await waiting("bob", { conversationId: "conv1" });
    expect((await sendToConversation(sendBody({ attachmentIds: [bobs] }))).status).toBe(400);
    const six = [];
    for (let i = 0; i < 6; i++) six.push(await waiting("alice", { conversationId: "conv1" }));
    expect((await sendToConversation(sendBody({ attachmentIds: six }))).status).toBe(400);
    expect(db.directMessages).toHaveLength(0);
    expect(userEvents.bob).toEqual([]);
  });

  it("is refused when the two share no server, and the files stay waiting", async () => {
    const id = await waiting("alice", { conversationId: "conv1" });
    db.members.splice(db.members.findIndex((m) => m.userId === "bob"), 1);
    expect((await sendToConversation(sendBody({ attachmentIds: [id] }))).status).toBe(403);
    expect(db.attachments[0].directMessageId).toBeNull();
  });
});

describe("when the files go", () => {
  /** A sent channel message with one file; returns both ids. */
  async function sentToChannel(author = "alice", channelId = "c1", serverId = "s1") {
    session.userId = author;
    const file = await waiting(author, { channelId });
    const res = await sendToChannel(sendBody({ attachmentIds: [file] }), serverId, channelId);
    expect(res.status).toBe(201);
    return { file, message: (await res.json()).id as string };
  }

  it("takes a file with its message", async () => {
    const keep = await sentToChannel();
    const gone = await sentToChannel();
    const res = await DELETE_CHANNEL_MESSAGE(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: "s1", channelId: "c1", messageId: gone.message }));
    expect(res.status).toBe(200);

    expect(db.attachments.map((f) => f.id)).toEqual([keep.file]);
    expect(await stored()).toEqual([keep.file]);
  });

  it("takes the file of a message a moderator removes", async () => {
    const bobs = await sentToChannel("bob");
    session.userId = "alice";
    // Someone else's message goes with a reason
    const res = await DELETE_CHANNEL_MESSAGE(
      new NextRequest("http://localhost/x", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Spam" }) }),
      ctx({ id: "s1", channelId: "c1", messageId: bobs.message }),
    );
    expect(res.status).toBe(200);
    expect(await stored()).toEqual([]);
  });

  it("leaves the file in place when the delete fails, and the message still shows it", async () => {
    const sent = await sentToChannel();
    db.prisma.message.delete.mockRejectedValueOnce(new Error("database down"));
    const res = await DELETE_CHANNEL_MESSAGE(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: "s1", channelId: "c1", messageId: sent.message }));
    expect(res.status).toBe(500);
    expect(await stored()).toEqual([sent.file]);
    expect(db.attachments).toHaveLength(1);
  });

  it("takes every file of a channel that is deleted, sent or waiting, and no other channel's", async () => {
    const inC1 = await sentToChannel("alice", "c1");
    const inC1Waiting = await waiting("bob", { channelId: "c1" });
    const inC1b = await sentToChannel("alice", "c1b");

    session.userId = "alice";
    const res = await DELETE_CHANNEL(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: "s1", channelId: "c1" }));
    expect(res.status).toBe(200);

    expect(await stored()).toEqual([inC1b.file]);
    expect(db.attachments.map((f) => f.id)).toEqual([inC1b.file]);
    expect(db.attachments.map((f) => f.id)).not.toContain(inC1.file);
    expect(db.attachments.map((f) => f.id)).not.toContain(inC1Waiting);
  });

  it("takes every file of a server that is deleted, and none of another server", async () => {
    await sentToChannel("alice", "c1");
    await sentToChannel("bob", "c1b");
    await waiting("alice", { channelId: "c1" });
    const elsewhere = await sentToChannel("carol", "c2", "s2");

    session.userId = "alice";
    const res = await DELETE_SERVER(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: "s1" }));
    expect(res.status).toBe(200);

    expect(await stored()).toEqual([elsewhere.file]);
    expect(db.attachments.map((f) => f.id)).toEqual([elsewhere.file]);
  });

  it("takes the files of a direct message with it, and of a conversation whose two sides are both gone", async () => {
    session.userId = "alice";
    const file = await waiting("alice", { conversationId: "conv1" });
    const sent = await (await sendToConversation(sendBody({ attachmentIds: [file] }))).json();

    const res = await DELETE_DIRECT_MESSAGE(new NextRequest("http://localhost/x", { method: "DELETE" }), ctx({ id: "conv1", messageId: sent.id }));
    expect(res.status).toBe(200);
    expect(await stored()).toEqual([]);
    expect(db.attachments).toHaveLength(0);
  });

  describe("when an account is deleted", () => {
    it("takes every file the person uploaded, wherever it went, and leaves the other person's files", async () => {
      const bobsInChannel = await sentToChannel("bob", "c1");
      const bobsWaiting = await waiting("bob", { channelId: "c1" });
      session.userId = "bob";
      const bobsDirect = await waiting("bob", { conversationId: "conv1" });
      await sendToConversation(sendBody({ attachmentIds: [bobsDirect] }));
      const alices = await sentToChannel("alice", "c1");
      const aliceDirect = await waiting("alice", { conversationId: "conv1" });
      session.userId = "alice";
      await sendToConversation(sendBody({ attachmentIds: [aliceDirect] }));

      session.userId = "bob";
      const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
      expect(res.status).toBe(200);

      expect((await stored()).sort()).toEqual([alices.file, aliceDirect].sort());
      expect(db.attachments.map((f) => f.id).sort()).toEqual([alices.file, aliceDirect].sort());
      for (const gone of [bobsInChannel.file, bobsWaiting, bobsDirect]) expect(await stored()).not.toContain(gone);
    });

    it("takes the files of a server the person owned, whoever uploaded them", async () => {
      const bobsOnAlicesServer = await sentToChannel("bob", "c1");
      const alicesOwn = await sentToChannel("alice", "c1b");
      const onCarolsServer = await sentToChannel("carol", "c2", "s2");
      // A server with other members is handed over or deleted first (account-delete-owner.test.ts): the others have left,
      // and the files they uploaded stay on the server's messages until it goes
      db.members.splice(0, db.members.length, ...db.members.filter((m) => !(m.serverId === "s1" && m.userId !== "alice")));

      session.userId = "alice";
      const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
      expect(res.status).toBe(200);

      expect(await stored()).toEqual([onCarolsServer.file]);
      for (const gone of [bobsOnAlicesServer.file, alicesOwn.file]) expect(db.attachments.map((f) => f.id)).not.toContain(gone);
    });

    it("keeps the files when the delete fails", async () => {
      const sent = await sentToChannel("bob", "c1");
      session.userId = "bob";
      db.prisma.user.delete.mockRejectedValueOnce(new Error("database down"));
      const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
      expect(res.status).toBe(500);
      expect(await stored()).toEqual([sent.file]);
    });
  });
});

describe("GET /api/user/export", () => {
  it("lists the files the person uploaded, with where each went and a path to download it", async () => {
    const inChannel = await waiting("alice", { channelId: "c1" }, "plan.png");
    await sendToChannel(sendBody({ attachmentIds: [inChannel] }));
    const inConversation = await waiting("alice", { conversationId: "conv1" }, "karta.png");
    await sendToConversation(sendBody({ attachmentIds: [inConversation] }));
    const stillWaiting = await waiting("alice", { channelId: "c1b" }, "later.png");
    const bobs = await waiting("bob", { channelId: "c1" }, "hemligt.png");

    const res = await EXPORT(new NextRequest("http://localhost/api/user/export"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.attachments.map((f: { id: string }) => f.id).sort()).toEqual([inChannel, inConversation, stillWaiting].sort());
    expect(body.attachments.map((f: { id: string }) => f.id)).not.toContain(bobs);
    const channelFile = body.attachments.find((f: { id: string }) => f.id === inChannel);
    expect(channelFile).toMatchObject({
      fileName: "plan.png",
      contentType: "image/png",
      size: PNG.length,
      serverId: "s1",
      serverName: "Server s1",
      channelName: "c1",
      conversationId: null,
      downloadPath: `/api/attachments/${inChannel}?download=1`,
    });
    expect(channelFile.messageId).toEqual(expect.any(String));
    const conversationFile = body.attachments.find((f: { id: string }) => f.id === inConversation);
    expect(conversationFile).toMatchObject({ conversationId: "conv1", withName: "Bob", serverId: null, channelName: null });
    // Not yet sent: no message
    expect(body.attachments.find((f: { id: string }) => f.id === stillWaiting).messageId).toBeNull();
  });

  it("holds no email address or stored path, and has an empty list for a person with no files", async () => {
    const id = await waiting("alice", { conversationId: "conv1" });
    await sendToConversation(sendBody({ attachmentIds: [id] }));
    const text = JSON.stringify(await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json());
    expect(text).not.toContain("bob@example.test");
    expect(text).not.toContain(dir);

    session.userId = "carol";
    expect((await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json()).attachments).toEqual([]);
  });
});
