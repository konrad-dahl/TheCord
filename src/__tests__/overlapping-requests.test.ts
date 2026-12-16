// @vitest-environment node
// Requests that overlap: a message sent while its author is kicked or its channel deleted is refused cleanly (the foreign
// key refusal becomes 403 or 404, never 500), and a channel create that loses the race for a position takes the next one.
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prisma } = vi.hoisted(() => ({
  prisma: {
    server: { findUnique: vi.fn(async () => ({ e2eeEnabledAt: null })) },
    message: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    channel: { findFirst: vi.fn(), findMany: vi.fn(), aggregate: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn(async () => 0) },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/auth", () => ({ getAcceptedUser: async () => ({ user: { id: "u1" }, refusal: null }) }));
vi.mock("@/lib/rbac", () => ({
  getServerMember: async () => ({ id: "m1", role: "GUEST" }),
  canPost: () => true,
  canCreateChannel: async () => true,
  canRenameChannel: async () => true,
  canReorderChannels: async () => true,
}));
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());
vi.mock("@/lib/moderation-db", () => ({ timeoutRefusal: async () => null }));
vi.mock("@/lib/mentions-server", () => ({
  keepMemberMentions: async (content: string) => ({ content, mentioned: [] }),
  announceMentions: async () => {},
}));

import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { POST as CREATE_CHANNEL } from "@/app/api/servers/[id]/channels/route";
import { PATCH as MOVE_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/route";

const refusal = (code: string, field_name?: string) =>
  new Prisma.PrismaClientKnownRequestError("refused", { code, clientVersion: "test", meta: { field_name } });
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const post = (body: unknown) =>
  new NextRequest("http://localhost/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

const send = () =>
  SEND(
    post({ clientId: crypto.randomUUID(), content: "hi", sentAt: new Date().toISOString(), sequence: 1 }),
    ctx({ id: "s1", channelId: "c1" })
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  prisma.message.findUnique.mockResolvedValue(null);
  prisma.channel.findFirst.mockResolvedValue({ id: "c1" });
  prisma.$transaction.mockImplementation(async (work: unknown) =>
    typeof work === "function" ? (work as (tx: unknown) => Promise<unknown>)(prisma) : Promise.all(work as Promise<unknown>[])
  );
});

describe("a message that overlaps a kick or a delete", () => {
  it("answers 403 when the membership went before the insert", async () => {
    prisma.message.create.mockRejectedValue(refusal("P2003", "Message_memberId_fkey (index)"));
    const res = await send();
    expect(res.status).toBe(403);
  });

  it("answers 404 when the channel went before the insert", async () => {
    prisma.message.create.mockRejectedValue(refusal("P2003", "Message_channelId_fkey (index)"));
    expect((await send()).status).toBe(404);
  });

  it("still answers 500 for an error that is not a foreign key refusal", async () => {
    prisma.message.create.mockRejectedValue(new Error("down"));
    expect((await send()).status).toBe(500);
  });
});

describe("two channel creates at once", () => {
  const create = () => CREATE_CHANNEL(post({ name: "news" }), ctx({ id: "s1" }));

  it("takes the next free position when the first try meets a taken one", async () => {
    prisma.channel.aggregate.mockResolvedValueOnce({ _max: { position: 1 } }).mockResolvedValueOnce({ _max: { position: 2 } });
    prisma.channel.create
      .mockRejectedValueOnce(refusal("P2002"))
      .mockImplementationOnce(async ({ data }) => ({ id: "n", createdAt: new Date(), topic: null, ...data }));
    prisma.channel.findFirst.mockResolvedValue(null);
    const res = await create();
    expect(res.status).toBe(201);
    expect(prisma.channel.create.mock.calls.map((c) => c[0].data.position)).toEqual([2, 3]);
  });

  it("writes the private flag and the list in the same locked section as the position", async () => {
    prisma.channel.aggregate.mockResolvedValue({ _max: { position: 1 } });
    prisma.channel.create.mockImplementation(async ({ data }) => ({ id: "n", createdAt: new Date(), topic: null, ...data }));
    const res = await CREATE_CHANNEL(post({ name: "staff", isPrivate: true, userIds: ["u2"] }), ctx({ id: "s1" }));
    expect(res.status).toBe(201);
    expect(prisma.channel.create.mock.calls[0][0].data).toMatchObject({ isPrivate: true, members: { create: [{ memberId: "u2" }] } });
    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(prisma.channel.create.mock.invocationCallOrder[0]);
  });

  it("answers 400 when a person on the list left the server between the check and the write", async () => {
    prisma.channel.aggregate.mockResolvedValue({ _max: { position: 1 } });
    prisma.channel.create.mockRejectedValue(refusal("P2003", "ChannelMember_memberId_fkey (index)"));
    const res = await CREATE_CHANNEL(post({ name: "staff", isPrivate: true, userIds: ["u2"] }), ctx({ id: "s1" }));
    expect(res.status).toBe(400);
    expect(prisma.channel.create).toHaveBeenCalledTimes(1);
  });

  it("answers 409 for a name that is taken, without retrying", async () => {
    prisma.channel.aggregate.mockResolvedValue({ _max: { position: 1 } });
    prisma.channel.create.mockRejectedValue(refusal("P2002"));
    prisma.channel.findFirst.mockResolvedValue({ id: "other" });
    expect((await create()).status).toBe(409);
    expect(prisma.channel.create).toHaveBeenCalledTimes(1);
  });
});

describe("the order of a server's channels is written under one lock", () => {
  const row = (id: string, name: string, position: number) => ({ id, name, position, topic: null, serverId: "s1", createdAt: new Date(position * 1000) });

  it("takes the server's row before a create reads the last position", async () => {
    prisma.channel.aggregate.mockResolvedValue({ _max: { position: 1 } });
    prisma.channel.create.mockImplementation(async ({ data }) => ({ id: "n", createdAt: new Date(), topic: null, ...data }));
    expect((await CREATE_CHANNEL(post({ name: "news" }), ctx({ id: "s1" }))).status).toBe(201);
    expect(String(prisma.$queryRaw.mock.calls[0][0])).toContain("FOR UPDATE");
    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(prisma.channel.aggregate.mock.invocationCallOrder[0]);
  });

  it("takes the server's row before a reorder writes a position", async () => {
    prisma.channel.findMany.mockResolvedValue([row("c1", "general", 0), row("c2", "news", 1), row("c3", "gear", 2)]);
    prisma.channel.update.mockImplementation(async ({ where, data }) => ({ ...row(where.id, "x", 0), ...data }));
    const res = await MOVE_CHANNEL(
      new NextRequest("http://localhost/api", { method: "PATCH", body: JSON.stringify({ position: 0 }), headers: { "content-type": "application/json" } }),
      ctx({ id: "s1", channelId: "c3" })
    );
    expect(res.status).toBe(200);
    expect(String(prisma.$queryRaw.mock.calls[0][0])).toContain("FOR UPDATE");
    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(prisma.channel.update.mock.invocationCallOrder[0]);
  });
});
