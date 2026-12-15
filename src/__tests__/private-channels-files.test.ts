// @vitest-environment node
// Files in a private channel, for each of the five people the cast describes (private-channels-cast.ts): putting one in the
// channel, claiming it for a message and reading it back. The routes run over the real rbac.ts and the real access rule, an
// in-memory database (fake-files-db.ts) and a temporary folder for the bytes. A file of a channel is read by whoever reads
// the channel, and by no one else, however they got the id.
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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
import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { GET as DOWNLOAD, DELETE as TAKE_BACK } from "@/app/api/attachments/[id]/route";
import { AttachmentClaimError, claimUploads } from "@/lib/attachments-db";
import { storedPath } from "@/lib/uploads";
import { cast, channelId, matrix, PRIVATE, PUBLIC, SERVER, seatTheCast } from "./private-channels-cast";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);

let dir: string;
const savedDir = process.env.UPLOADS_DIR;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-private-"));
  process.env.UPLOADS_DIR = dir;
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
  await rm(dir, { recursive: true, force: true });
});

/** A file already on a message of the channel, bytes on disk. */
async function sentFile(channel: string, uploaderId: string) {
  const id = crypto.randomUUID();
  const message = `msg-${id}`;
  db.messages.push({ id: message, channelId: channel, serverId: SERVER });
  db.addAttachment({ id, fileName: "plan.png", contentType: "image/png", size: PNG.length, uploaderId, channelId: channel, messageId: message });
  await writeFile(storedPath(id), PNG);
  return id;
}

/** A file waiting in the composer of the channel. */
async function waitingFile(channel: string, uploaderId: string) {
  const id = crypto.randomUUID();
  db.addAttachment({ id, fileName: "plan.png", contentType: "image/png", size: PNG.length, uploaderId, channelId: channel });
  await writeFile(storedPath(id), PNG);
  return id;
}

const download = (userId: string, id: string) => {
  session.userId = userId;
  return DOWNLOAD(new NextRequest(`http://localhost/api/attachments/${id}`), ctx({ id }));
};

const upload = (userId: string, channel: string) => {
  session.userId = userId;
  return UPLOAD(
    new NextRequest("http://localhost/api/upload?name=plan.png", { method: "POST", body: PNG, headers: { "content-type": "image/png" } }),
    ctx({ id: SERVER, channelId: channel }),
  );
};

const send = (userId: string, channel: string, attachmentIds: string[]) => {
  session.userId = userId;
  return SEND(
    new NextRequest("http://localhost/api/m", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: crypto.randomUUID(), content: "here it is", sentAt: new Date().toISOString(), sequence: 1, attachmentIds }),
    }),
    ctx({ id: SERVER, channelId: channel }),
  );
};

describe.each(matrix)("a $person and a file of the $channel channel", ({ channel, person, reads }) => {
  const id = channelId(channel);
  const who = cast[person];

  it(`${reads ? "reads" : "is told there is no such file for"} a file sent in it`, async () => {
    const file = await sentFile(id, cast.owner);
    const res = await download(who, file);
    expect(res.status).toBe(reads ? 200 : 404);
    if (!reads) expect(await res.json()).toEqual({ error: "Attachment not found" });
  });

  it(`${reads ? "can" : "cannot"} put a file in it, and nothing is stored when they cannot`, async () => {
    const res = await upload(who, id);
    expect(res.status).toBe(reads ? 201 : person === "stranger" ? 403 : 404);
    expect(db.attachments).toHaveLength(reads ? 1 : 0);
    expect(await readdir(dir)).toHaveLength(reads ? 1 : 0);
  });

  it(`${reads ? "can" : "cannot"} send a message that carries a file they uploaded`, async () => {
    // The file was uploaded while they could read the channel (a person since taken off its list: the case that matters)
    const file = await waitingFile(id, who);
    const res = await send(who, id, [file]);
    expect(res.status).toBe(reads ? 201 : person === "stranger" ? 403 : 404);
    expect(db.attachments.find((f) => f.id === file)!.messageId).toBe(reads ? ((await res.json()) as { id: string }).id : null);
  });
});

describe("a file waiting in the composer", () => {
  it("is read by the person who uploaded it and by no one else, a reader of the channel or not", async () => {
    const file = await waitingFile(PRIVATE, cast.member);
    expect((await download(cast.member, file)).status).toBe(200);
    for (const other of [cast.owner, cast.moderator, cast.outsider]) expect((await download(other, file)).status).toBe(404);
  });
});

describe("a file when the list changes", () => {
  it("is read by someone put on the list afterwards, files from before included", async () => {
    const file = await sentFile(PRIVATE, cast.owner);
    expect((await download(cast.outsider, file)).status).toBe(404);
    db.listOn(PRIVATE, cast.outsider);
    expect((await download(cast.outsider, file)).status).toBe(200);
  });

  it("is no longer read once the person comes off the list", async () => {
    const file = await sentFile(PRIVATE, cast.owner);
    expect((await download(cast.member, file)).status).toBe(200);
    db.channelMembers.length = 0;
    const res = await download(cast.member, file);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Attachment not found" });
  });

  it("is no longer read once the person leaves the server", async () => {
    const file = await sentFile(PRIVATE, cast.owner);
    db.members.splice(db.members.findIndex((m) => m.userId === cast.member), 1);
    expect((await download(cast.member, file)).status).toBe(404);
  });

  it("is read by the owner and a moderator, whoever sent it and whether or not they are listed", async () => {
    const file = await sentFile(PRIVATE, cast.member);
    expect((await download(cast.owner, file)).status).toBe(200);
    expect((await download(cast.moderator, file)).status).toBe(200);
  });

  it("answers a guest who is not listed the same as for an id that was never made", async () => {
    const file = await sentFile(PRIVATE, cast.owner);
    const closed = await download(cast.outsider, file);
    const never = await download(cast.outsider, crypto.randomUUID());
    expect(closed.status).toBe(never.status);
    expect(await closed.json()).toEqual(await never.json());
  });

  it("is the uploader's to bin even after they come off the list, and no one else's", async () => {
    const file = await waitingFile(PRIVATE, cast.member);
    const binned = (userId: string) => {
      session.userId = userId;
      return TAKE_BACK(new NextRequest(`http://localhost/api/attachments/${file}`, { method: "DELETE" }), ctx({ id: file }));
    };
    db.channelMembers.length = 0;
    expect((await binned(cast.owner)).status).toBe(404);
    expect((await binned(cast.member)).status).toBe(200);
    expect(db.attachments).toHaveLength(0);
  });
});

describe("claiming a file inside the transaction that saves the message", () => {
  const claim = (uploaderId: string, ids: string[]) =>
    db.prisma.$transaction((tx: unknown) =>
      claimUploads(tx as never, { ids, uploaderId, place: { channelId: PRIVATE, messageId: "msg-new" } }),
    );

  it("takes the file for a person who reads the channel", async () => {
    const file = await waitingFile(PRIVATE, cast.member);
    expect(await claim(cast.member, [file])).toHaveLength(1);
  });

  it("refuses it, and attaches nothing, for a person taken off the list after they uploaded it", async () => {
    const file = await waitingFile(PRIVATE, cast.member);
    db.channelMembers.length = 0;
    await expect(claim(cast.member, [file])).rejects.toBeInstanceOf(AttachmentClaimError);
    expect(db.attachments.find((f) => f.id === file)!.messageId).toBeNull();
  });

  it("refuses it for a guest who was never on the list", async () => {
    const file = await waitingFile(PRIVATE, cast.outsider);
    await expect(claim(cast.outsider, [file])).rejects.toBeInstanceOf(AttachmentClaimError);
  });
});
