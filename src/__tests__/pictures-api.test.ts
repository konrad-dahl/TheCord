// @vitest-environment node
// Profile pictures and server icons. The routes run over the real rbac.ts, an in-memory database and a real temporary
// folder for the bytes: what the server makes of the bytes (the type, the 2 MB cap), who may change a picture, who may
// read one back, and that a replaced picture, a removed account and a removed server take their files with them.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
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

import { PUT as PUT_AVATAR, DELETE as DELETE_AVATAR } from "@/app/api/user/avatar/route";
import { PUT as PUT_ICON, DELETE as DELETE_ICON } from "@/app/api/servers/[id]/icon/route";
import { GET as GET_PICTURE } from "@/app/api/pictures/[id]/route";
import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { DELETE as DELETE_SERVER } from "@/app/api/servers/[id]/route";
import { GET as EXPORT } from "@/app/api/user/export/route";
import { MAX_PICTURE_BYTES } from "@/lib/pictures";
import { storedPath } from "@/lib/uploads";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const bytes = (head: number[], length = 64) => Uint8Array.from({ length }, (_, i) => head[i] ?? 0);
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0]);
const GIF = bytes([...Buffer.from("GIF89a")]);
const WEBP = bytes([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")]);
const text = (value: string) => new TextEncoder().encode(value);

let dir: string;
const savedDir = process.env.UPLOADS_DIR;
const stored = async () => (await readdir(dir)).sort();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-pictures-"));
  process.env.UPLOADS_DIR = dir;
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  db.reset();
  for (const [id, name] of [
    ["alice", "Alice"],
    ["bob", "Bob"],
    ["carol", "Carol"],
    ["dave", "Dave"],
    ["erin", "Erin"],
  ] as const) {
    db.addUser(id, name);
  }
  // s1: alice owns it, bob is a guest, erin a moderator. carol is in no server but has a conversation with alice;
  // dave shares nothing with anyone.
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s1", "GUEST");
  db.join("erin", "s1", "MODERATOR");
  db.addConversation("conv1", "alice", "carol");
  session.userId = "alice";
});

afterEach(async () => {
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

function put(body: BodyInit | null, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/picture", {
    method: "PUT",
    body,
    headers: { "content-type": "image/png", ...headers },
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
}
const setAvatar = (body: BodyInit | null, headers?: Record<string, string>) => PUT_AVATAR(put(body, headers));
const setIcon = (body: BodyInit | null, server = "s1", headers?: Record<string, string>) => PUT_ICON(put(body, headers), ctx({ id: server }));
const read = (id: string, headers: Record<string, string> = {}) =>
  GET_PICTURE(new NextRequest(`http://localhost/api/pictures/${id}`, { headers }), ctx({ id }));
const del = (url = "http://localhost/x") => new NextRequest(url, { method: "DELETE" });

/** A body of `length` bytes sent in chunks, with no declared length, as a chunked upload arrives. */
function chunked(length: number, head: Uint8Array = PNG) {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= length) return controller.close();
      const size = Math.min(64 * 1024, length - sent);
      const chunk = new Uint8Array(size);
      if (sent === 0) chunk.set(head.subarray(0, Math.min(head.length, size)));
      sent += size;
      controller.enqueue(chunk);
    },
  });
}

/** Alice's picture, set through the route. */
async function aliceHasAPicture() {
  session.userId = "alice";
  const res = await setAvatar(PNG);
  expect(res.status).toBe(200);
  return (await res.json()).avatarId as string;
}

describe("the type is found from the bytes", () => {
  it.each([
    ["png", PNG, "image/png"],
    ["jpeg", JPEG, "image/jpeg"],
    ["gif", GIF, "image/gif"],
    ["webp", WEBP, "image/webp"],
  ])("takes a %s picture and stores it under its id", async (_name, body, type) => {
    const res = await setAvatar(body);
    expect(res.status).toBe(200);
    const { avatarId } = await res.json();
    expect(await stored()).toEqual([avatarId]);
    expect(db.users.find((u) => u.id === "alice")).toMatchObject({ avatarId, avatarType: type, avatarSize: body.length });
  });

  it.each([
    ["SVG", text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ["HTML", text("<!doctype html><script>alert(1)</script>")],
    ["plain text", text("hello")],
    ["a PDF", text("%PDF-1.7 body")],
    ["an executable", bytes([0x4d, 0x5a, 0x90])],
  ])("refuses %s with 415 and leaves nothing on the disk, whatever type the client claims", async (_name, body) => {
    const res = await setAvatar(body, { "content-type": "image/png" });
    expect(res.status).toBe(415);
    expect((await res.json()).error).toBe("The picture must be a png, jpeg, gif or webp image");
    expect(await stored()).toEqual([]);
    expect(db.users.find((u) => u.id === "alice")!.avatarId).toBeNull();
  });

  it("takes a real image whatever the client says it is", async () => {
    const res = await setAvatar(PNG, { "content-type": "text/html" });
    expect(res.status).toBe(200);
    expect(db.users.find((u) => u.id === "alice")!.avatarType).toBe("image/png");
  });

  it("refuses an empty body with 400", async () => {
    expect((await setAvatar(new Uint8Array(0))).status).toBe(400);
    expect(await stored()).toEqual([]);
  });

  it("serves a stored picture with the type that was found, and never one the client claimed", async () => {
    const id = await aliceHasAPicture();
    const res = await read(id);
    expect(res.headers.get("content-type")).toBe("image/png");
  });
});

describe("the size cap is 2 MB", () => {
  it("takes a picture of exactly 2 MB", async () => {
    const res = await setAvatar(chunked(MAX_PICTURE_BYTES));
    expect(res.status).toBe(200);
    expect(db.users.find((u) => u.id === "alice")!.avatarSize).toBe(MAX_PICTURE_BYTES);
  });

  it("answers 413 at once when the declared length is over, and writes nothing", async () => {
    const res = await setAvatar(PNG, { "content-length": String(MAX_PICTURE_BYTES + 1) });
    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe("The picture is larger than 2 MB");
    expect(await stored()).toEqual([]);
  });

  it("stops a chunked body that passes the limit, and removes what it had written", async () => {
    const res = await setAvatar(chunked(MAX_PICTURE_BYTES + 1));
    expect(res.status).toBe(413);
    expect(await stored()).toEqual([]);
    expect(db.users.find((u) => u.id === "alice")!.avatarId).toBeNull();
  });

  it("applies to a server icon in the same way", async () => {
    expect((await setIcon(chunked(MAX_PICTURE_BYTES + 1))).status).toBe(413);
    expect(await stored()).toEqual([]);
  });

  it("refuses a picture over the limit that is a valid type too, keeping the picture the person had", async () => {
    const before = await aliceHasAPicture();
    expect((await setAvatar(chunked(MAX_PICTURE_BYTES + 5))).status).toBe(413);
    expect(db.users.find((u) => u.id === "alice")!.avatarId).toBe(before);
    expect(await stored()).toEqual([before]);
  });
});

describe("changing a picture", () => {
  it("answers 401 to someone who is not signed in", async () => {
    session.userId = null;
    expect((await setAvatar(PNG)).status).toBe(401);
    expect((await DELETE_AVATAR(del())).status).toBe(401);
    expect((await setIcon(PNG)).status).toBe(401);
    expect(await stored()).toEqual([]);
  });

  it("replaces the old picture: the new id is stored and the old file is removed", async () => {
    const first = await aliceHasAPicture();
    const second = (await (await setAvatar(JPEG)).json()).avatarId as string;
    expect(second).not.toBe(first);
    expect(await stored()).toEqual([second]);
    expect(db.users.find((u) => u.id === "alice")).toMatchObject({ avatarId: second, avatarType: "image/jpeg" });
  });

  it("removes the picture and its file on DELETE", async () => {
    await aliceHasAPicture();
    const res = await DELETE_AVATAR(del());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ avatarId: null });
    expect(await stored()).toEqual([]);
    expect(db.users.find((u) => u.id === "alice")).toMatchObject({ avatarId: null, avatarType: null, avatarSize: null });
  });

  it("changes only the signed-in person's own picture", async () => {
    session.userId = "bob";
    await setAvatar(GIF);
    expect(db.users.find((u) => u.id === "alice")!.avatarId).toBeNull();
    expect(db.users.find((u) => u.id === "bob")!.avatarType).toBe("image/gif");
  });

  it("removes the file when the row cannot be written, so no file is left that nothing points at", async () => {
    db.prisma.$transaction.mockRejectedValueOnce(new Error("database down"));
    const res = await setAvatar(PNG);
    expect(res.status).toBe(500);
    expect(await stored()).toEqual([]);
  });
});

describe("a server icon is the owner's to change", () => {
  it.each([
    ["a guest", "bob"],
    ["a moderator", "erin"],
    ["someone outside the server", "dave"],
  ])("refuses %s with 403 before taking the body", async (_name, who) => {
    session.userId = who;
    expect((await setIcon(PNG)).status).toBe(403);
    expect((await PUT_ICON(del(), ctx({ id: "s1" }))).status).toBe(403);
    expect((await DELETE_ICON(del(), ctx({ id: "s1" }))).status).toBe(403);
    expect(await stored()).toEqual([]);
    expect(db.servers[0].iconId).toBeNull();
  });

  it("lets the owner set, replace and remove it", async () => {
    const first = (await (await setIcon(PNG)).json()).iconId as string;
    expect(db.servers[0]).toMatchObject({ iconId: first, iconType: "image/png", iconSize: PNG.length });
    const second = (await (await setIcon(WEBP)).json()).iconId as string;
    expect(await stored()).toEqual([second]);
    const res = await DELETE_ICON(del(), ctx({ id: "s1" }));
    expect(await res.json()).toEqual({ iconId: null });
    expect(await stored()).toEqual([]);
    expect(db.servers[0]).toMatchObject({ iconId: null, iconType: null, iconSize: null });
  });

  it("refuses a file that is not an image for an icon too", async () => {
    expect((await setIcon(text("<svg></svg>"))).status).toBe(415);
    expect(await stored()).toEqual([]);
  });
});

describe("who may read a picture", () => {
  it("answers 401 to someone who is not signed in", async () => {
    const id = await aliceHasAPicture();
    session.userId = null;
    expect((await read(id)).status).toBe(401);
  });

  it("lets the owner of the picture read it", async () => {
    const id = await aliceHasAPicture();
    const res = await read(id);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  it("lets someone who shares a server with them read it", async () => {
    const id = await aliceHasAPicture();
    for (const who of ["bob", "erin"]) {
      session.userId = who;
      expect((await read(id)).status).toBe(200);
    }
  });

  it("lets someone who has a conversation with them and shares no server read it", async () => {
    const id = await aliceHasAPicture();
    session.userId = "carol";
    expect((await read(id)).status).toBe(200);
  });

  it("answers 404 to someone who shares neither, the same as for an id that does not exist", async () => {
    const id = await aliceHasAPicture();
    session.userId = "dave";
    const refused = await read(id);
    const missing = await read("11111111-1111-4111-8111-111111111111");
    expect(refused.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await refused.json()).toEqual(await missing.json());
  });

  it("stops reading once the two no longer share a server or a conversation", async () => {
    const id = await aliceHasAPicture();
    session.userId = "bob";
    expect((await read(id)).status).toBe(200);
    db.members.splice(db.members.findIndex((m) => m.userId === "bob"), 1);
    expect((await read(id)).status).toBe(404);
  });

  it("answers 404 to an id that is not an id, and builds no path from it", async () => {
    for (const id of ["../etc/passwd", "..%2F..%2Fsecret", "not-an-id", ""]) expect((await read(id)).status).toBe(404);
  });

  it("answers 404 for the old picture's id once it is replaced", async () => {
    const first = await aliceHasAPicture();
    await setAvatar(JPEG);
    expect((await read(first)).status).toBe(404);
  });

  it("lets only the members of a server read its icon", async () => {
    const { iconId } = await (await setIcon(GIF)).json();
    for (const who of ["alice", "bob", "erin"]) {
      session.userId = who;
      expect((await read(iconId)).status).toBe(200);
    }
    for (const who of ["carol", "dave"]) {
      session.userId = who;
      expect((await read(iconId)).status).toBe(404);
    }
  });

  it("sends it inline with its own type, nosniff, a sandbox policy and a private cache, and never as a page", async () => {
    const id = await aliceHasAPicture();
    const res = await read(id);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toBe("inline");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("cache-control")).toBe("private, max-age=300");
    expect(res.headers.get("content-length")).toBe(String(PNG.length));
  });

  it("answers 304 without the bytes to a browser that holds the picture", async () => {
    const id = await aliceHasAPicture();
    const res = await read(id, { "if-none-match": `"${id}"` });
    expect(res.status).toBe(304);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("");
  });

  it("answers 404 and logs when the file is missing from the disk", async () => {
    const id = await aliceHasAPicture();
    await rm(storedPath(id));
    expect((await read(id)).status).toBe(404);
  });

  it("never serves what a stored row says if it is not an image type", async () => {
    const id = await aliceHasAPicture();
    db.users.find((u) => u.id === "alice")!.avatarType = "text/html";
    expect((await read(id)).status).toBe(404);
  });
});

describe("a removed account or server takes its pictures with it", () => {
  it("deleting an account removes the person's picture and the icons of the servers they owned", async () => {
    const own = await aliceHasAPicture();
    const icon = (await (await setIcon(PNG)).json()).iconId as string;
    session.userId = "bob";
    const bobs = (await (await setAvatar(GIF)).json()).avatarId as string;
    expect((await stored()).sort()).toEqual([bobs, icon, own].sort());

    // A server with other members has to be handed over or deleted first (see account-delete-owner.test.ts), so the two
    // others have left it
    db.members.splice(0, db.members.length, ...db.members.filter((m) => m.userId === "alice"));
    session.userId = "alice";
    const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
    expect(res.status).toBe(200);
    expect(await stored()).toEqual([bobs]);
  });

  it("keeps the pictures when the delete fails", async () => {
    const own = await aliceHasAPicture();
    db.members.splice(0, db.members.length, ...db.members.filter((m) => m.userId === "alice"));
    db.prisma.user.delete.mockRejectedValueOnce(new Error("database down"));
    const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
    expect(res.status).toBe(500);
    expect(await stored()).toEqual([own]);
  });

  it("deleting a server removes its icon and leaves the members' pictures", async () => {
    const icon = (await (await setIcon(PNG)).json()).iconId as string;
    session.userId = "bob";
    const bobs = (await (await setAvatar(GIF)).json()).avatarId as string;
    session.userId = "alice";
    expect((await stored()).sort()).toEqual([bobs, icon].sort());

    const res = await DELETE_SERVER(del(), ctx({ id: "s1" }));
    expect(res.status).toBe(200);
    expect(await stored()).toEqual([bobs]);
  });

  it("keeps the icon when the server delete fails", async () => {
    const icon = (await (await setIcon(PNG)).json()).iconId as string;
    db.prisma.server.delete.mockRejectedValueOnce(new Error("database down"));
    await expect(DELETE_SERVER(del(), ctx({ id: "s1" }))).rejects.toThrow("database down");
    expect(await stored()).toEqual([icon]);
  });
});

describe("the data export", () => {
  it("lists the picture with its type, size and a path to fetch it", async () => {
    const id = await aliceHasAPicture();
    const body = await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json();
    expect(body.user.profilePicture).toEqual({ id, contentType: "image/png", size: PNG.length, downloadPath: `/api/pictures/${id}` });
    // The bytes are not in the file, and the path is one the person may fetch
    expect(JSON.stringify(body)).not.toContain(Buffer.from(PNG).toString("base64"));
    expect((await read(id)).status).toBe(200);
    expect(new Uint8Array(await readFile(storedPath(id)))).toEqual(PNG);
  });

  it("has no picture for a person who set none", async () => {
    session.userId = "bob";
    const body = await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json();
    expect(body.user.profilePicture).toBeNull();
  });
});
