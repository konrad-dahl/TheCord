// @vitest-environment node
// The channels routes and what every channel changes in the routes around them: who may do what, what a bad request
// gets, that messages and their cursor stay inside one channel, that a new server starts with general, and that the
// data export names each message's channel.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// getAcceptedUser is the terms gate over getAuthenticatedUser; these tests are about the routes behind it, so it lets the mocked user through.
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  return { getAuthenticatedUser, getVerifiedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }), getAcceptedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }), isServerMember: vi.fn() };
});
vi.mock("@/lib/rbac", () => ({
  getServerMember: vi.fn(),
  canPost: vi.fn(),
  isServerOwner: vi.fn(),
  canGenerateInvite: vi.fn(),
  canCreateChannel: vi.fn(),
  canRenameChannel: vi.fn(),
  canReorderChannels: vi.fn(),
  canDeleteChannel: vi.fn(),
}));
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels(["c1", "c2"]));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", async () => ({
  prisma: {
    ...(await import("./fake-account-records")).createAccountRecords().models,
    channel: { findMany: vi.fn(), findFirst: vi.fn(), aggregate: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn(), delete: vi.fn() },
    message: { findMany: vi.fn(), findFirst: vi.fn() },
    server: { create: vi.fn(), count: vi.fn(), findUnique: vi.fn(async () => ({ e2eeEnabledAt: null })) },
    user: { findUnique: vi.fn() },
    directMessage: { findMany: vi.fn(async () => []) },
    attachment: { findMany: vi.fn(async () => []) },
    ban: { findMany: vi.fn(async () => []) },
    userBlock: { findMany: vi.fn(async () => []) },
    report: { findMany: vi.fn(async () => []) },
    timeout: { findMany: vi.fn(async () => []) },
    auditEntry: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser } from "@/lib/auth";
import { canCreateChannel, canRenameChannel, canReorderChannels, getServerMember, isServerOwner } from "@/lib/rbac";
import { GET as LIST, POST as CREATE } from "@/app/api/servers/[id]/channels/route";
import { PATCH, DELETE } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { GET as MESSAGES } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { POST as CREATE_SERVER } from "@/app/api/servers/route";
import { GET as EXPORT } from "@/app/api/user/export/route";

const at = new Date("2026-12-14T09:00:00Z");
const channelRow = (id: string, name: string, position: number) => ({ id, name, position, serverId: "s1", createdAt: at });
const request = (method: string, body?: unknown, url = "http://localhost/api") =>
  new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getAuthenticatedUser).mockResolvedValue({ id: "u-me", name: "Me", email: "me@example.test" } as never);
  vi.mocked(prisma.$transaction).mockImplementation((async (work: unknown) =>
    typeof work === "function"
      ? (work as (tx: unknown) => Promise<unknown>)(prisma)
      : Promise.all(work as Promise<unknown>[])) as never);
});

describe("GET /api/servers/[id]/channels", () => {
  it("needs a session", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null);
    expect((await LIST(request("GET"), ctx({ id: "s1" }))).status).toBe(401);
  });

  it("is for members: someone outside the server gets 403", async () => {
    vi.mocked(getServerMember).mockResolvedValue(null);
    const res = await LIST(request("GET"), ctx({ id: "s1" }));
    expect(res.status).toBe(403);
    expect(prisma.channel.findMany).not.toHaveBeenCalled();
  });

  it("lists the server's channels in the order they are shown", async () => {
    vi.mocked(getServerMember).mockResolvedValue({ id: "m1", role: MemberRole.GUEST } as never);
    vi.mocked(prisma.channel.findMany).mockResolvedValue([channelRow("c1", "general", 0), channelRow("c2", "gear", 1)] as never);

    const res = await LIST(request("GET"), ctx({ id: "s1" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.channels.map((c: { name: string }) => c.name)).toEqual(["general", "gear"]);
    const query = vi.mocked(prisma.channel.findMany).mock.calls[0][0]!;
    expect(query.where).toEqual({ serverId: "s1" });
    expect(query.orderBy).toEqual([{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }]);
  });
});

describe("POST /api/servers/[id]/channels", () => {
  beforeEach(() => {
    vi.mocked(canCreateChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.aggregate).mockResolvedValue({ _max: { position: 2 } } as never);
    vi.mocked(prisma.channel.create).mockResolvedValue(channelRow("c4", "gear-talk", 3) as never);
  });

  it("needs a session", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null);
    expect((await CREATE(request("POST", { name: "x" }), ctx({ id: "s1" }))).status).toBe(401);
  });

  it("is for the Owner: anyone else gets 403 and nothing is written", async () => {
    vi.mocked(canCreateChannel).mockResolvedValue(false);
    const res = await CREATE(request("POST", { name: "gear" }), ctx({ id: "s1" }));
    expect(res.status).toBe(403);
    expect(prisma.channel.create).not.toHaveBeenCalled();
  });

  it("makes the name of what was typed and puts the channel after the last one", async () => {
    const res = await CREATE(request("POST", { name: "Gear Talk" }), ctx({ id: "s1" }));
    expect(res.status).toBe(201);
    expect(vi.mocked(prisma.channel.create).mock.calls[0][0].data).toEqual({ serverId: "s1", name: "gear-talk", kind: "TEXT", position: 3 });
  });

  it("puts the first channel of a server at position 0", async () => {
    vi.mocked(prisma.channel.aggregate).mockResolvedValue({ _max: { position: null } } as never);
    await CREATE(request("POST", { name: "gear" }), ctx({ id: "s1" }));
    expect(vi.mocked(prisma.channel.create).mock.calls[0][0].data).toMatchObject({ position: 0 });
  });

  it.each([
    ["an empty name", { name: "" }, "Channel name cannot be empty"],
    ["a name of 33 characters", { name: "x".repeat(33) }, "Channel name must be 32 characters or less"],
    ["a name with an underscore", { name: "no_way" }, "Channel name may only use lowercase letters, digits and dashes"],
    ["no name", {}, null],
  ])("answers 400 for %s", async (_label, body, message) => {
    const res = await CREATE(request("POST", body), ctx({ id: "s1" }));
    expect(res.status).toBe(400);
    if (message) expect((await res.json()).error).toBe(message);
    expect(prisma.channel.create).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/servers/[id]/channels/[channelId]", () => {
  const channels = [channelRow("c1", "general", 0), channelRow("c2", "gear", 1)];
  beforeEach(() => {
    vi.mocked(canRenameChannel).mockResolvedValue(true);
    vi.mocked(canReorderChannels).mockResolvedValue(true);
    vi.mocked(prisma.channel.findMany).mockResolvedValue(channels as never);
  });

  it("needs a session", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null);
    expect((await PATCH(request("PATCH", { name: "x" }), ctx({ id: "s1", channelId: "c2" }))).status).toBe(401);
  });

  it("answers 400 for a body with nothing to change", async () => {
    const res = await PATCH(request("PATCH", {}), ctx({ id: "s1", channelId: "c2" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("At least one field must be provided");
  });

  it("answers 400 for a negative position", async () => {
    expect((await PATCH(request("PATCH", { position: -1 }), ctx({ id: "s1", channelId: "c2" }))).status).toBe(400);
  });

  it("refuses a rename by someone who is not the Owner", async () => {
    vi.mocked(canRenameChannel).mockResolvedValue(false);
    const res = await PATCH(request("PATCH", { name: "x" }), ctx({ id: "s1", channelId: "c2" }));
    expect(res.status).toBe(403);
    expect(prisma.channel.update).not.toHaveBeenCalled();
  });

  it("refuses a move by someone who is not the Owner", async () => {
    vi.mocked(canReorderChannels).mockResolvedValue(false);
    const res = await PATCH(request("PATCH", { position: 0 }), ctx({ id: "s1", channelId: "c2" }));
    expect(res.status).toBe(403);
    expect(prisma.channel.update).not.toHaveBeenCalled();
  });

  it("answers 404 for a channel the server does not have", async () => {
    const res = await PATCH(request("PATCH", { name: "x" }), ctx({ id: "s1", channelId: "c-elsewhere" }));
    expect(res.status).toBe(404);
  });

  it("answers 409 when the name is taken", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { Prisma } = await import("@prisma/client");
    vi.mocked(prisma.channel.update).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "5" })
    );
    const res = await PATCH(request("PATCH", { name: "general" }), ctx({ id: "s1", channelId: "c2" }));
    expect(res.status).toBe(409);
  });

  it("writes only what changed: a rename leaves the positions alone", async () => {
    vi.mocked(prisma.channel.update).mockResolvedValue(channelRow("c2", "reviews", 1) as never);
    await PATCH(request("PATCH", { name: "Reviews" }), ctx({ id: "s1", channelId: "c2" }));
    expect(vi.mocked(prisma.channel.update).mock.calls.map((c) => c[0])).toEqual([{ where: { id: "c2" }, data: { name: "reviews" } }]);
  });

  it("a move writes the new position of every channel that changed place, and no other", async () => {
    vi.mocked(prisma.channel.update).mockImplementation((async (args: { where: { id: string }; data: { position: number } }) => ({
      ...channelRow(args.where.id, args.where.id, 0),
      ...args.data,
    })) as never);
    await PATCH(request("PATCH", { position: 0 }), ctx({ id: "s1", channelId: "c2" }));
    const writes = vi.mocked(prisma.channel.update).mock.calls.map((c) => [c[0].where.id, c[0].data]);
    // Each moved channel steps to a free negative place first (the position index is unique), then takes its own
    expect(writes).toEqual([
      ["c2", { position: -1 }],
      ["c1", { position: -2 }],
      ["c2", { position: 0 }],
      ["c1", { position: 1 }],
    ]);
  });
});

describe("DELETE /api/servers/[id]/channels/[channelId]", () => {
  it("needs a session", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null);
    expect((await DELETE(request("DELETE"), ctx({ id: "s1", channelId: "c2" }))).status).toBe(401);
  });

  it("answers 404 for a channel the server does not have, once the person is known to be the Owner", async () => {
    const { canDeleteChannel } = await import("@/lib/rbac");
    vi.mocked(canDeleteChannel).mockResolvedValue(false);
    vi.mocked(isServerOwner).mockResolvedValue(true);
    vi.mocked(prisma.channel.findFirst).mockResolvedValue(null);
    expect((await DELETE(request("DELETE"), ctx({ id: "s1", channelId: "c-elsewhere" }))).status).toBe(404);
  });

  it("answers 404 when another request deleted the channel a moment earlier", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { canDeleteChannel } = await import("@/lib/rbac");
    const { Prisma } = await import("@prisma/client");
    vi.mocked(canDeleteChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.count).mockResolvedValue(3);
    vi.mocked(prisma.channel.delete).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Record not found", { code: "P2025", clientVersion: "5" })
    );
    expect((await DELETE(request("DELETE"), ctx({ id: "s1", channelId: "c2" }))).status).toBe(404);
  });
});

describe("GET /api/servers/[id]/channels/[channelId]/messages", () => {
  beforeEach(() => {
    vi.mocked(getServerMember).mockResolvedValue({ id: "m1", role: MemberRole.GUEST } as never);
    vi.mocked(prisma.channel.findFirst).mockResolvedValue({ id: "c1" } as never);
    vi.mocked(prisma.message.findMany).mockResolvedValue([] as never);
  });

  it("answers 404 for a channel the server does not have, and reads no messages", async () => {
    vi.mocked(prisma.channel.findFirst).mockResolvedValue(null);
    const res = await MESSAGES(request("GET"), ctx({ id: "s1", channelId: "c-elsewhere" }));
    expect(res.status).toBe(404);
    expect(prisma.message.findMany).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.channel.findFirst).mock.calls[0][0]!.where).toEqual({ id: "c-elsewhere", serverId: "s1" });
  });

  it("is for members", async () => {
    vi.mocked(getServerMember).mockResolvedValue(null);
    expect((await MESSAGES(request("GET"), ctx({ id: "s1", channelId: "c1" }))).status).toBe(403);
  });

  it("reads the messages of the one channel", async () => {
    await MESSAGES(request("GET"), ctx({ id: "s1", channelId: "c1" }));
    expect(vi.mocked(prisma.message.findMany).mock.calls[0][0]!.where).toEqual({ channelId: "c1" });
  });

  it("looks for the cursor inside the channel, so a message of another channel is no cursor", async () => {
    vi.mocked(prisma.message.findFirst).mockResolvedValue(null);
    await MESSAGES(request("GET", undefined, "http://localhost/api?before=m-other"), ctx({ id: "s1", channelId: "c1" }));
    expect(vi.mocked(prisma.message.findFirst).mock.calls[0][0]!.where).toEqual({ id: "m-other", channelId: "c1" });
    expect(vi.mocked(prisma.message.findMany).mock.calls[0][0]!.where).toEqual({ channelId: "c1" });
  });

  it("pages older messages of the channel from the cursor by time, sequence and id", async () => {
    const sentAt = new Date("2026-12-14T10:00:00Z");
    vi.mocked(prisma.message.findFirst).mockResolvedValue({ id: "m5", sentAt, sequence: 5 } as never);
    await MESSAGES(request("GET", undefined, "http://localhost/api?before=m5&limit=50"), ctx({ id: "s1", channelId: "c1" }));
    const query = vi.mocked(prisma.message.findMany).mock.calls[0][0]!;
    expect(query.where).toEqual({
      channelId: "c1",
      OR: [
        { sentAt: { lt: sentAt } },
        { sentAt, sequence: { lt: 5 } },
        { sentAt, sequence: 5, id: { lt: "m5" } },
      ],
    });
    expect(query.take).toBe(50);
  });
});

describe("POST /api/servers", () => {
  it("creates the server with its general channel in the one write, so a server never exists without a channel", async () => {
    vi.mocked(prisma.server.create).mockResolvedValue({
      id: "s9",
      name: "Crew",
      inviteCode: "abc",
      isRestricted: false,
      createdAt: at,
      owner: { id: "u-me", name: "Me", email: "me@example.test" },
      members: [],
      channels: [channelRow("c1", "general", 0)],
    } as never);

    const res = await CREATE_SERVER(request("POST", { name: "Crew", isRestricted: false }));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(prisma.server.create).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.server.create).mock.calls[0][0].data.channels).toEqual({ create: { name: "general", position: 0 } });
    expect(body.channels).toEqual([expect.objectContaining({ name: "general", position: 0 })]);
  });
});

describe("GET /api/user/export", () => {
  it("names the channel of every message", async () => {
    // The messages are found by their author, not through the membership
    const server = { name: "Crew" };
    vi.mocked(prisma.message.findMany).mockResolvedValue([
      { id: "msg-1", content: "Hej", sentAt: at, serverId: "s1", server, channelId: "c1", channel: { name: "general", isPrivate: false } },
      { id: "msg-2", content: "Gear?", sentAt: at, serverId: "s1", server, channelId: "c2", channel: { name: "gear", isPrivate: false } },
    ] as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u-me",
      email: "me@example.test",
      name: "Me",
      createdAt: at,
      servers: [],
      mentions: [],
      reactions: [],
      memberships: [
        {
          id: "m1",
          role: MemberRole.GUEST,
          createdAt: at,
          reads: [],
          server: { id: "s1", name: "Crew", createdAt: at },
        },
      ],
    } as never);

    const res = await EXPORT(request("GET"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.messages.map((m: { channelName: string; content: string }) => [m.channelName, m.content])).toEqual([
      ["general", "Hej"],
      ["gear", "Gear?"],
    ]);
    // The channel's name is read with each message, and the messages are the ones the person is the author of
    expect(vi.mocked(prisma.message.findMany).mock.calls[0][0]).toMatchObject({
      where: { authorUserId: "u-me" },
      select: expect.objectContaining({ channel: { select: { name: true, nameSealed: true, isPrivate: true } } }),
    });
  });
});
