// @vitest-environment node
// The names of a server on end-to-end encryption (the cut-over card; D-0417, D-0423): a switched server takes a sealed name for the
// server and for each channel and keeps no plain one, the plain column holds the row's id, the sealed bytes reach the clients as
// base64url, and a dump of the rows holds no readable name. The routes are the real ones over the in-memory social database.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  const { vi } = await import("vitest");
  const { Prisma } = await import("@prisma/client");
  type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const db = createFakeSocialDb();
  const models = db.prisma as unknown as Record<string, Record<string, unknown>>;
  let made = 0;
  models.channel.create = vi.fn(async ({ data }: { data: Row }) => {
    const { members, ...columns } = data;
    const row = { id: `made-${++made}`, topic: null, isPrivate: false, nameSealed: null, createdAt: new Date(), ...columns };
    // The id and the name within a server are unique, and the real client says so with this error
    if (db.channels.some((c) => c.id === row.id || (c.serverId === row.serverId && c.name === row.name))) throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "5" });
    db.channels.push(row);
    for (const { memberId } of (members?.create ?? []) as { memberId: string }[]) db.channelMembers.push({ channelId: row.id, memberId });
    return row;
  });
  models.channel.update = vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
    const row = db.channels.find((c) => c.id === where.id)!;
    Object.assign(row, data);
    return row;
  });
  models.channel.aggregate = vi.fn(async ({ where }: { where: { serverId: string } }) => ({
    _max: { position: Math.max(-1, ...db.channels.filter((c) => c.serverId === where.serverId).map((c) => c.position)) },
  }));
  models.server.update = vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
    const row = db.servers.find((s) => s.id === where.id)!;
    Object.assign(row, data);
    return { ...row, owner: db.users.find((u) => u.id === row.ownerId), invites: [], members: [] };
  });
  models.attachment = { findMany: vi.fn(async () => []) };
  models.e2eeGroup = { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) };
  models.e2eePendingJoin = { deleteMany: vi.fn(async () => ({ count: 0 })) };
  models.e2eeGroupMember = { findMany: vi.fn(async () => []) };
  return { db, session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));
vi.mock("@/lib/invites", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/invites")>()),
  liveInvitesInclude: () => ({}),
  inviteSummary: () => ({}),
}));

import { POST as CREATE } from "@/app/api/servers/[id]/channels/route";
import { PATCH as RENAME } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { PATCH as PATCH_SERVER } from "@/app/api/servers/[id]/route";
import { sealedNameSchema, opaqueId, SEALED_NAME_MAX_BYTES, SEALED_NAME_MIN_BYTES } from "@/lib/sealed-names";
import { toRealtimeChannel } from "@/lib/realtime/channel";

const sealed = (n: number, size = 40) => Buffer.alloc(size, n).toString("base64url");
/** What a device sends to make a channel: an id of its own picking and the name sealed for it. */
const channel = (n: number, size?: number) => ({ id: crypto.randomUUID(), sealedName: sealed(n, size) });
const json = (method: string, body: unknown) =>
  new NextRequest("http://localhost/api", { method, headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify(body) });
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

async function create(body: unknown) {
  session.userId = "owner";
  const res = await CREATE(json("POST", body), ctx({ id: "s1" }));
  return { status: res.status, body: await res.json() };
}
async function rename(channelId: string, body: unknown) {
  session.userId = "owner";
  const res = await RENAME(json("PATCH", body), ctx({ id: "s1", channelId }));
  return { status: res.status, body: await res.json() };
}
async function renameServer(body: unknown) {
  session.userId = "owner";
  const res = await PATCH_SERVER(json("PATCH", body), ctx({ id: "s1" }));
  return { status: res.status, body: await res.json() };
}
const frozen = () => void (db.servers.find((s) => s.id === "s1")!.e2eeEnabledAt = new Date());

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.addUser("owner", "Owen");
  db.addServer("s1", "owner");
  db.servers[0].name = "Konrad's secret club";
  db.addChannel("c1", "s1");
  db.channels[0].name = "plans-for-the-surprise";
  db.join("owner", "s1", "OWNER");
});
afterEach(() => vi.unstubAllEnvs());

describe("a server that is not switched", () => {
  it("names its channels in plain text as before, and refuses a sealed name", async () => {
    const made = await create({ name: "Weekend Plans" });
    expect(made.status).toBe(201);
    expect(made.body.channel.name).toBe("weekend-plans");
    expect(made.body.channel.nameSealed).toBeUndefined();
    expect((await rename("c1", { sealedName: sealed(1) })).body.error).toBe("not_switched");
    expect((await renameServer({ sealedName: sealed(1) })).body.error).toBe("not_switched");
  });
});

describe("a switched server", () => {
  beforeEach(frozen);

  it("makes a channel from a sealed name: the row's name is its id, and the clients get the sealed bytes", async () => {
    const asked = channel(7);
    const made = await create(asked);
    expect(made.status).toBe(201);
    // The row has the id the name was sealed for
    expect(made.body.channel.id).toBe(asked.id);
    const row = db.channels.find((c) => c.id === made.body.channel.id)!;
    expect(row.name).toBe(asked.id);
    expect(Buffer.from(row.nameSealed).equals(Buffer.alloc(40, 7))).toBe(true);
    expect(made.body.channel.nameSealed).toBe(sealed(7));
    expect(made.body.channel.name).toBe(row.name);
    // Two channels get two ids, so the unique name of a server is kept
    const second = await create(channel(7));
    expect(second.status).toBe(201);
    expect(second.body.channel.name).not.toBe(made.body.channel.name);
  });

  it("asks for the new channel's id, and refuses one that is taken", async () => {
    expect((await create({ sealedName: sealed(1) })).status).toBe(400);
    expect((await create({ id: "c1", sealedName: sealed(1) })).status).toBe(400);
    const asked = channel(1);
    expect((await create(asked)).status).toBe(201);
    const again = await create(asked);
    expect([again.status, again.body.error]).toEqual([409, "A channel with that id already exists"]);
    expect(db.channels).toHaveLength(2);
  });

  it("refuses a plain name, on create and on rename, and a sealed name that is not the size of one", async () => {
    expect((await create({ name: "general-chat" })).body.error).toBe("sealed_name_required");
    expect((await create({ name: "general-chat", sealedName: sealed(1) })).body.error).toBe("sealed_name_required");
    expect((await create({})).status).toBe(400);
    expect((await create(channel(1, SEALED_NAME_MIN_BYTES - 1))).status).toBe(400);
    expect((await create(channel(1, SEALED_NAME_MAX_BYTES + 1))).status).toBe(400);
    expect((await create({ id: crypto.randomUUID(), sealedName: "not base64!" })).status).toBe(400);
    expect((await rename("c1", { name: "plain" })).body.error).toBe("sealed_name_required");
    expect((await renameServer({ name: "Plain name" })).body.error).toBe("sealed_name_required");
    expect(db.channels.map((c) => c.name)).toEqual(["plans-for-the-surprise"]);
  });

  it("renames a channel and the server with a new sealed name, and changes no plain column", async () => {
    const before = db.channels[0].name;
    const renamed = await rename("c1", { sealedName: sealed(9) });
    expect(renamed.status).toBe(200);
    expect(renamed.body.channel.nameSealed).toBe(sealed(9));
    expect(db.channels[0].name).toBe(before);
    expect(Buffer.from(db.channels[0].nameSealed).equals(Buffer.alloc(40, 9))).toBe(true);
    const server = await renameServer({ sealedName: sealed(5) });
    expect(server.status).toBe(200);
    expect(server.body.nameSealed).toBe(sealed(5));
    expect(db.servers[0].name).toBe("Konrad's secret club");
  });

  it("writes no channel name in the log of who reads a channel", async () => {
    db.addUser("mia", "Mia");
    db.join("mia", "s1", "GUEST");
    db.addChannel("c2", "s1");
    const res = await rename("c1", { isPrivate: true, userIds: ["mia"] });
    expect(res.status).toBe(200);
    const entries = db.moderation.audit.filter((a) => a.action === "CHANNEL_ACCESS");
    expect(entries).toHaveLength(1);
    expect(entries[0].reason).toBe("made private");
  });

  it("leaves no readable name in the rows a created channel and a rename touched", async () => {
    await create(channel(3));
    await rename("c1", { sealedName: sealed(4) });
    const dump = JSON.stringify(db.channels.map(({ id, name, nameSealed }) => ({ id, name, nameSealed: nameSealed ? Buffer.from(nameSealed).toString("hex") : null })));
    expect(dump).not.toContain("weekend");
    expect(dump).not.toContain("surprise".repeat(2));
  });
});

describe("the wire", () => {
  it("carries the sealed name as base64url only when the channel has one", () => {
    const base = { id: "c", name: "general", position: 0, serverId: "s", createdAt: new Date(0) };
    expect(toRealtimeChannel(base)).not.toHaveProperty("nameSealed");
    expect(toRealtimeChannel({ ...base, nameSealed: Buffer.alloc(40, 1) }).nameSealed).toBe(sealed(1));
  });

  it("takes a sealed name of the size a name makes and no other", () => {
    expect(sealedNameSchema.safeParse(sealed(1, SEALED_NAME_MIN_BYTES)).success).toBe(true);
    expect(sealedNameSchema.safeParse(sealed(1, SEALED_NAME_MAX_BYTES)).success).toBe(true);
    expect(sealedNameSchema.safeParse(sealed(1, SEALED_NAME_MIN_BYTES - 1)).success).toBe(false);
    const made = opaqueId();
    expect(made.name).toBe(made.id);
    expect(made.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(opaqueId().id).not.toBe(made.id);
  });
});
