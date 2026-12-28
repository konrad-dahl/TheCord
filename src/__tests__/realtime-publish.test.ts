// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// getAcceptedUser is the terms gate over getAuthenticatedUser; these tests are about the routes behind it, so it lets the mocked user through.
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  return { getAuthenticatedUser, getVerifiedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }), getAcceptedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }), isServerMember: vi.fn() };
});
vi.mock("@/lib/rbac-message-edit", () => ({ canEditMessage: vi.fn() }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ deleteClerkUser: vi.fn() }));
vi.mock("@/lib/rbac", () => ({
  getServerMember: vi.fn(),
  canPost: vi.fn(),
  getMessageRemoval: vi.fn(),
  resolveMemberAction: vi.fn(),
  canDeleteServer: vi.fn(),
  canEditServer: vi.fn(),
  isServerOwner: vi.fn(),
  canCreateChannel: vi.fn(),
  canRenameChannel: vi.fn(),
  canReorderChannels: vi.fn(),
  canDeleteChannel: vi.fn(),
}));
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), delete: vi.fn() },
    channel: { findFirst: vi.fn(), findMany: vi.fn(), aggregate: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn(), delete: vi.fn() },
    member: { delete: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(async () => null) },
    report: { count: vi.fn(async () => 0) },
    timeout: { findUnique: vi.fn(async () => null) },
    auditEntry: { create: vi.fn() },
    server: { delete: vi.fn(), findUnique: vi.fn(async () => ({ iconId: null })), findMany: vi.fn(async () => []) },
    user: { delete: vi.fn() },
    conversation: { deleteMany: vi.fn() },
    waitlistSignup: { deleteMany: vi.fn() },
    e2eeGroup: { deleteMany: vi.fn() },
    attachment: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

import { getAuthenticatedUser } from "@/lib/auth";
import {
  getServerMember,
  canPost,
  getMessageRemoval,
  resolveMemberAction,
  canDeleteServer,
  canCreateChannel,
  canRenameChannel,
  canReorderChannels,
  canDeleteChannel,
  isServerOwner,
} from "@/lib/rbac";
import { canEditMessage } from "@/lib/rbac-message-edit";
import { prisma } from "@/lib/prisma";
import { POST } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { PATCH, DELETE as DELETE_MESSAGE } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { POST as POST_CHANNEL } from "@/app/api/servers/[id]/channels/route";
import { PATCH as PATCH_CHANNEL, DELETE as DELETE_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { DELETE as KICK_MEMBER } from "@/app/api/servers/[id]/members/[memberId]/route";
import { DELETE as DELETE_SERVER } from "@/app/api/servers/[id]/route";
import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";

const alice = { id: "user-alice", clerkId: "mock-alice", email: "alice@example.com" };

/** A message row as Prisma returns it with its author. */
const row = {
  id: "msg-1",
  clientId: "3f1c2d8e-5a0b-4f7e-9a41-2b6c8d0e1f23",
  content: "Hej",
  status: "SENT",
  sentAt: new Date("2026-12-14T10:00:00.000Z"),
  sequence: 1,
  memberId: "member-alice",
  serverId: "server-a",
  channelId: "chan-1",
  createdAt: new Date("2026-12-14T10:00:00.100Z"),
  member: {
    id: "member-alice",
    role: "GUEST",
    userId: alice.id,
    serverId: "server-a",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    user: { id: alice.id, name: "Alice", email: "alice@example.com" },
  },
};

/** A channel row as Prisma returns it. */
const chan = (id: string, name: string, position: number) => ({
  id,
  name,
  position,
  serverId: "server-a",
  createdAt: new Date(`2026-12-1${position}T10:00:00.000Z`),
});

function request(url: string, method: string, body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("Write routes publish after the database write commits", () => {
  let events: RealtimeEvent[];
  let unsubscribe: () => void;
  /** What had been written to the database when each event was published. */
  let writesSeenAtPublish: string[][];
  let written: string[];

  const record = (name: string) => {
    written.push(name);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    events = [];
    written = [];
    writesSeenAtPublish = [];
    unsubscribe = subscribe("server-a", (event) => {
      events.push(event);
      writesSeenAtPublish.push([...written]);
    });
    vi.mocked(getAuthenticatedUser).mockResolvedValue(alice as never);
    vi.mocked(getServerMember).mockResolvedValue({ id: "member-alice", role: "GUEST" } as never);
    vi.mocked(canPost).mockResolvedValue(true);
    vi.mocked(prisma.channel.findFirst).mockResolvedValue({ id: "chan-1" } as never);
    vi.mocked(prisma.$transaction).mockImplementation((async (work: unknown) =>
      typeof work === "function"
        ? (work as (tx: unknown) => Promise<unknown>)(prisma)
        : Promise.all(work as Promise<unknown>[])) as never);
  });

  afterEach(() => {
    unsubscribe();
  });

  it("POST message: message.created, once, after the insert", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.message.create).mockImplementation((async () => {
      record("message.create");
      return row;
    }) as never);

    const res = await POST(
      request("/api/servers/server-a/channels/chan-1/messages", "POST", {
        clientId: "3f1c2d8e-5a0b-4f7e-9a41-2b6c8d0e1f23",
        content: "Hej",
        sentAt: new Date().toISOString(),
        sequence: 1,
      }),
      { params: Promise.resolve({ id: "server-a", channelId: "chan-1" }) }
    );

    expect(res.status).toBe(201);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "message.created",
      message: { id: "msg-1", channelId: "chan-1", content: "Hej", sequence: 1, status: "SENT", member: { role: "GUEST" } },
    });
    expect(writesSeenAtPublish[0]).toEqual(["message.create"]);
  });

  it("POST message: a repeated send of the same clientId publishes nothing again", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({ ...row, content: "Hej", sequence: 1 } as never);

    const res = await POST(
      request("/api/servers/server-a/channels/chan-1/messages", "POST", {
        clientId: "3f1c2d8e-5a0b-4f7e-9a41-2b6c8d0e1f23",
        content: "Hej",
        sentAt: new Date().toISOString(),
        sequence: 1,
      }),
      { params: Promise.resolve({ id: "server-a", channelId: "chan-1" }) }
    );

    expect(res.status).toBe(201);
    expect(prisma.message.create).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("POST message: a refused post publishes nothing", async () => {
    vi.mocked(canPost).mockResolvedValue(false);

    const res = await POST(
      request("/api/servers/server-a/channels/chan-1/messages", "POST", {}),
      { params: Promise.resolve({ id: "server-a", channelId: "chan-1" }) }
    );

    expect(res.status).toBe(403);
    expect(events).toEqual([]);
  });

  it("PATCH message: message.updated with the new content, after the update", async () => {
    vi.mocked(canEditMessage).mockResolvedValue(true);
    vi.mocked(prisma.message.update).mockImplementation((async () => {
      record("message.update");
      return { ...row, content: "Hej då" };
    }) as never);

    const res = await PATCH(request("/api/servers/server-a/channels/chan-1/messages/msg-1", "PATCH", { content: "Hej då" }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-1", messageId: "msg-1" }),
    });

    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "message.updated", message: { id: "msg-1", content: "Hej då" } });
    expect(writesSeenAtPublish[0]).toEqual(["message.update"]);
  });

  it("PATCH message: an edit that adds a mention sends the mentioned person no notice", async () => {
    const heard: DirectEvent[] = [];
    const stop = subscribeUser("user-bob", (event) => heard.push(event));
    vi.mocked(canEditMessage).mockResolvedValue(true);
    vi.mocked(prisma.member.findMany).mockResolvedValue([{ userId: "user-bob" }] as never);
    vi.mocked(prisma.message.update).mockResolvedValue({ ...row, content: "Hej <@user-bob>" } as never);

    const res = await PATCH(request("/api/servers/server-a/channels/chan-1/messages/msg-1", "PATCH", { content: "Hej <@user-bob>" }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-1", messageId: "msg-1" }),
    });
    stop();

    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(heard).toEqual([]);
  });

  it("PATCH message: a refused edit publishes nothing", async () => {
    vi.mocked(canEditMessage).mockResolvedValue(false);

    const res = await PATCH(request("/api/servers/server-a/channels/chan-1/messages/msg-1", "PATCH", { content: "x" }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-1", messageId: "msg-1" }),
    });

    expect(res.status).toBe(403);
    expect(events).toEqual([]);
  });

  it("DELETE message: message.deleted carrying the deleted message, after the delete", async () => {
    vi.mocked(getMessageRemoval).mockResolvedValue({ own: true, authorUserId: alice.id });
    vi.mocked(prisma.message.delete).mockImplementation((async () => {
      record("message.delete");
      return row;
    }) as never);

    const res = await DELETE_MESSAGE(request("/api/servers/server-a/channels/chan-1/messages/msg-1", "DELETE"), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-1", messageId: "msg-1" }),
    });

    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "message.deleted", message: { id: "msg-1", content: "Hej" } });
    expect(writesSeenAtPublish[0]).toEqual(["message.delete"]);
  });

  it("DELETE message by a moderator is published the same way", async () => {
    // The route has one delete for the author and for moderation; getMessageRemoval decides, the event is the same.
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ id: "user-moderator" } as never);
    vi.mocked(getMessageRemoval).mockResolvedValue({ own: false, authorUserId: alice.id });
    vi.mocked(prisma.message.delete).mockResolvedValue(row as never);

    await DELETE_MESSAGE(request("/api/servers/server-a/channels/chan-1/messages/msg-1", "DELETE", { reason: "Spam" }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-1", messageId: "msg-1" }),
    });

    expect(events.map((e) => e.type)).toEqual(["message.deleted"]);
  });

  it("DELETE message: a refused delete publishes nothing", async () => {
    vi.mocked(getMessageRemoval).mockResolvedValue(null);

    const res = await DELETE_MESSAGE(request("/api/servers/server-a/channels/chan-1/messages/msg-1", "DELETE"), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-1", messageId: "msg-1" }),
    });

    expect(res.status).toBe(403);
    expect(prisma.message.delete).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("DELETE message: a failed delete publishes nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getMessageRemoval).mockResolvedValue({ own: true, authorUserId: alice.id });
    vi.mocked(prisma.message.delete).mockRejectedValue(new Error("gone"));

    const res = await DELETE_MESSAGE(request("/api/servers/server-a/channels/chan-1/messages/msg-1", "DELETE"), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-1", messageId: "msg-1" }),
    });

    expect(res.status).toBe(500);
    expect(events).toEqual([]);
  });

  it("POST message: a channel of another server is refused and publishes nothing", async () => {
    vi.mocked(prisma.channel.findFirst).mockResolvedValue(null);

    const res = await POST(
      request("/api/servers/server-a/channels/chan-x/messages", "POST", {
        clientId: "3f1c2d8e-5a0b-4f7e-9a41-2b6c8d0e1f23",
        content: "Hej",
        sentAt: new Date().toISOString(),
        sequence: 1,
      }),
      { params: Promise.resolve({ id: "server-a", channelId: "chan-x" }) }
    );

    expect(res.status).toBe(404);
    expect(prisma.message.create).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("POST channel: channel.created at the end of the list, after the insert", async () => {
    vi.mocked(canCreateChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.aggregate).mockResolvedValue({ _max: { position: 1 } } as never);
    vi.mocked(prisma.channel.create).mockImplementation((async () => {
      record("channel.create");
      return chan("chan-3", "gear", 2);
    }) as never);

    const res = await POST_CHANNEL(request("/api/servers/server-a/channels", "POST", { name: "Gear Talk" }), {
      params: Promise.resolve({ id: "server-a" }),
    });

    expect(res.status).toBe(201);
    expect(vi.mocked(prisma.channel.create).mock.calls[0][0].data).toMatchObject({ name: "gear-talk", position: 2, serverId: "server-a" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "channel.created", channel: { id: "chan-3", name: "gear", position: 2 } });
    expect(writesSeenAtPublish[0]).toEqual(["channel.create"]);
  });

  it("POST channel: a refused create publishes nothing", async () => {
    vi.mocked(canCreateChannel).mockResolvedValue(false);

    const res = await POST_CHANNEL(request("/api/servers/server-a/channels", "POST", { name: "gear" }), {
      params: Promise.resolve({ id: "server-a" }),
    });

    expect(res.status).toBe(403);
    expect(prisma.channel.create).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("POST channel: a name in use answers 409 and publishes nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(canCreateChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.aggregate).mockResolvedValue({ _max: { position: 0 } } as never);
    vi.mocked(prisma.channel.create).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "5" })
    );

    const res = await POST_CHANNEL(request("/api/servers/server-a/channels", "POST", { name: "general" }), {
      params: Promise.resolve({ id: "server-a" }),
    });

    expect(res.status).toBe(409);
    expect(events).toEqual([]);
  });

  it("PATCH channel: a rename publishes channel.updated for that channel only", async () => {
    vi.mocked(canRenameChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.findMany).mockResolvedValue([chan("chan-1", "general", 0), chan("chan-2", "critique", 1)] as never);
    vi.mocked(prisma.channel.update).mockImplementation((async (args: { where: { id: string }; data: { name: string } }) => {
      record(`channel.update ${args.where.id}`);
      return { ...chan("chan-2", "critique", 1), ...args.data };
    }) as never);

    const res = await PATCH_CHANNEL(request("/api/servers/server-a/channels/chan-2", "PATCH", { name: "reviews" }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-2" }),
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([
      { type: "channel.updated", channel: expect.objectContaining({ id: "chan-2", name: "reviews", position: 1 }), audience: null },
    ]);
    expect(writesSeenAtPublish[0]).toEqual(["channel.update chan-2"]);
  });

  it("PATCH channel: a move renumbers the list and publishes every channel that changed place", async () => {
    vi.mocked(canReorderChannels).mockResolvedValue(true);
    vi.mocked(prisma.channel.findMany).mockResolvedValue([
      chan("chan-1", "general", 0),
      chan("chan-2", "critique", 1),
      chan("chan-3", "assets", 2),
    ] as never);
    vi.mocked(prisma.channel.update).mockImplementation((async (args: { where: { id: string }; data: { position: number } }) => {
      record(`channel.update ${args.where.id}`);
      const base = { "chan-1": chan("chan-1", "general", 0), "chan-2": chan("chan-2", "critique", 1), "chan-3": chan("chan-3", "assets", 2) }[args.where.id]!;
      return { ...base, ...args.data };
    }) as never);

    // The last channel goes to the top: the other two move down one place.
    const res = await PATCH_CHANNEL(request("/api/servers/server-a/channels/chan-3", "PATCH", { position: 0 }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-3" }),
    });

    expect(res.status).toBe(200);
    expect(events.map((e) => (e.type === "channel.updated" ? [e.channel.id, e.channel.position] : e.type))).toEqual([
      ["chan-3", 0],
      ["chan-1", 1],
      ["chan-2", 2],
    ]);
    // Each moved channel is written twice: to a free negative place first, then to its own (the position index is unique)
    expect(writesSeenAtPublish.every((seen) => seen.length === 6)).toBe(true);
  });

  it("PATCH channel: a move to the place it already has publishes nothing", async () => {
    vi.mocked(canReorderChannels).mockResolvedValue(true);
    vi.mocked(prisma.channel.findMany).mockResolvedValue([chan("chan-1", "general", 0), chan("chan-2", "critique", 1)] as never);

    const res = await PATCH_CHANNEL(request("/api/servers/server-a/channels/chan-2", "PATCH", { position: 1 }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-2" }),
    });

    expect(res.status).toBe(200);
    expect(prisma.channel.update).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("PATCH channel: a refused rename or move publishes nothing", async () => {
    vi.mocked(canRenameChannel).mockResolvedValue(false);
    vi.mocked(canReorderChannels).mockResolvedValue(false);

    const rename = await PATCH_CHANNEL(request("/api/servers/server-a/channels/chan-2", "PATCH", { name: "x" }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-2" }),
    });
    const move = await PATCH_CHANNEL(request("/api/servers/server-a/channels/chan-2", "PATCH", { position: 0 }), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-2" }),
    });

    expect([rename.status, move.status]).toEqual([403, 403]);
    expect(prisma.channel.update).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("DELETE channel: channel.deleted carrying the channel, after the delete", async () => {
    vi.mocked(canDeleteChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.count).mockResolvedValue(2);
    vi.mocked(prisma.channel.delete).mockImplementation((async () => {
      record("channel.delete");
      return chan("chan-2", "critique", 1);
    }) as never);

    const res = await DELETE_CHANNEL(request("/api/servers/server-a/channels/chan-2", "DELETE"), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-2" }),
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([{ type: "channel.deleted", channel: expect.objectContaining({ id: "chan-2", name: "critique" }), audience: null }]);
    expect(writesSeenAtPublish[0]).toEqual(["channel.delete"]);
  });

  it("DELETE channel: the last channel of a server is refused and nothing is published", async () => {
    vi.mocked(canDeleteChannel).mockResolvedValue(false);
    vi.mocked(isServerOwner).mockResolvedValue(true);
    vi.mocked(prisma.channel.findFirst).mockResolvedValue({ id: "chan-1" } as never);

    const res = await DELETE_CHANNEL(request("/api/servers/server-a/channels/chan-1", "DELETE"), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-1" }),
    });

    expect(res.status).toBe(409);
    expect(prisma.channel.delete).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("DELETE channel: a count taken under the lock stops a second delete that raced the first", async () => {
    vi.mocked(canDeleteChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.count).mockResolvedValue(1);

    const res = await DELETE_CHANNEL(request("/api/servers/server-a/channels/chan-2", "DELETE"), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-2" }),
    });

    expect(res.status).toBe(409);
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.channel.delete).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("DELETE channel: a person who is not the owner is refused with 403", async () => {
    vi.mocked(canDeleteChannel).mockResolvedValue(false);
    vi.mocked(isServerOwner).mockResolvedValue(false);

    const res = await DELETE_CHANNEL(request("/api/servers/server-a/channels/chan-2", "DELETE"), {
      params: Promise.resolve({ id: "server-a", channelId: "chan-2" }),
    });

    expect(res.status).toBe(403);
    expect(events).toEqual([]);
  });

  it("kick member: member.removed for that user, after the delete", async () => {
    vi.mocked(resolveMemberAction).mockResolvedValue({ actor: { id: "member-alice" }, target: { id: "member-bob", userId: "user-bob", role: "GUEST" } } as never);
    vi.mocked(prisma.member.deleteMany).mockImplementation((async () => {
      record("member.delete");
      return { count: 1 };
    }) as never);

    const res = await KICK_MEMBER(request("/api/servers/server-a/members/member-bob", "DELETE"), {
      params: Promise.resolve({ id: "server-a", memberId: "member-bob" }),
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([{ type: "member.removed", userId: "user-bob", memberId: "member-bob" }]);
    expect(writesSeenAtPublish[0]).toEqual(["member.delete"]);
  });

  it("kick member: a refused kick publishes nothing", async () => {
    vi.mocked(resolveMemberAction).mockResolvedValue(null);

    const res = await KICK_MEMBER(request("/api/servers/server-a/members/member-bob", "DELETE"), {
      params: Promise.resolve({ id: "server-a", memberId: "member-bob" }),
    });

    expect(res.status).toBe(403);
    expect(events).toEqual([]);
  });

  it("delete server: every member is removed, after the delete", async () => {
    vi.mocked(canDeleteServer).mockResolvedValue(true);
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      { id: "member-alice", userId: alice.id },
      { id: "member-bob", userId: "user-bob" },
    ] as never);
    vi.mocked(prisma.server.delete).mockImplementation((async () => {
      record("server.delete");
      return {};
    }) as never);

    const res = await DELETE_SERVER(request("/api/servers/server-a", "DELETE"), {
      params: Promise.resolve({ id: "server-a" }),
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([
      { type: "member.removed", userId: alice.id, memberId: "member-alice" },
      { type: "member.removed", userId: "user-bob", memberId: "member-bob" },
    ]);
    expect(writesSeenAtPublish.every((seen) => seen.includes("server.delete"))).toBe(true);
  });

  it("delete account: the person's memberships are removed in every server they were in, after the delete", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      { id: "member-alice", userId: alice.id, serverId: "server-a" },
      { id: "member-alice-b", userId: alice.id, serverId: "server-b" },
    ] as never);
    vi.mocked(prisma.user.delete).mockImplementation((async () => {
      record("user.delete");
      return {};
    }) as never);
    const inB: RealtimeEvent[] = [];
    const stopB = subscribe("server-b", (event) => inB.push(event));

    const res = await DELETE_ACCOUNT(request("/api/user/delete", "DELETE"));
    stopB();

    expect(res.status).toBe(200);
    expect(events).toEqual([{ type: "member.removed", userId: alice.id, memberId: "member-alice", accountDeleted: true }]);
    expect(inB).toEqual([{ type: "member.removed", userId: alice.id, memberId: "member-alice-b", accountDeleted: true }]);
    expect(writesSeenAtPublish[0]).toEqual(["user.delete"]);
  });

  it("delete account: nothing is published when the delete fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      { id: "member-alice", userId: alice.id, serverId: "server-a" },
    ] as never);
    vi.mocked(prisma.user.delete).mockRejectedValue(new Error("constraint"));

    const res = await DELETE_ACCOUNT(request("/api/user/delete", "DELETE"));

    expect(res.status).toBe(500);
    expect(events).toEqual([]);
  });
});
