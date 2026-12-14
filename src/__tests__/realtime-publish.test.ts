// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ getAuthenticatedUser: vi.fn(), isServerMember: vi.fn() }));
vi.mock("@/lib/rbac-message-edit", () => ({ canEditMessage: vi.fn() }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ deleteClerkUser: vi.fn() }));
vi.mock("@/lib/rbac", () => ({
  getServerMember: vi.fn(),
  canPost: vi.fn(),
  canDeleteMessage: vi.fn(),
  canKickMember: vi.fn(),
  canDeleteServer: vi.fn(),
  canEditServer: vi.fn(),
  isServerOwner: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    member: { delete: vi.fn(), findMany: vi.fn() },
    server: { delete: vi.fn() },
    user: { delete: vi.fn() },
  },
}));

import { getAuthenticatedUser } from "@/lib/auth";
import { getServerMember, canPost, canDeleteMessage, canKickMember, canDeleteServer } from "@/lib/rbac";
import { canEditMessage } from "@/lib/rbac-message-edit";
import { prisma } from "@/lib/prisma";
import { POST } from "@/app/api/servers/[id]/messages/route";
import { PATCH, DELETE as DELETE_MESSAGE } from "@/app/api/servers/[id]/messages/[messageId]/route";
import { DELETE as KICK_MEMBER } from "@/app/api/servers/[id]/members/[memberId]/route";
import { DELETE as DELETE_SERVER } from "@/app/api/servers/[id]/route";
import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";

const alice = { id: "user-alice", clerkId: "mock-alice" };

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
      request("/api/servers/server-a/messages", "POST", {
        clientId: "3f1c2d8e-5a0b-4f7e-9a41-2b6c8d0e1f23",
        content: "Hej",
        sentAt: new Date().toISOString(),
        sequence: 1,
      }),
      { params: Promise.resolve({ id: "server-a" }) }
    );

    expect(res.status).toBe(201);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "message.created",
      message: { id: "msg-1", content: "Hej", sequence: 1, status: "SENT", member: { role: "GUEST" } },
    });
    expect(writesSeenAtPublish[0]).toEqual(["message.create"]);
  });

  it("POST message: a repeated send of the same clientId publishes nothing again", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({ ...row, content: "Hej", sequence: 1 } as never);

    const res = await POST(
      request("/api/servers/server-a/messages", "POST", {
        clientId: "3f1c2d8e-5a0b-4f7e-9a41-2b6c8d0e1f23",
        content: "Hej",
        sentAt: new Date().toISOString(),
        sequence: 1,
      }),
      { params: Promise.resolve({ id: "server-a" }) }
    );

    expect(res.status).toBe(201);
    expect(prisma.message.create).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("POST message: a refused post publishes nothing", async () => {
    vi.mocked(canPost).mockResolvedValue(false);

    const res = await POST(
      request("/api/servers/server-a/messages", "POST", {}),
      { params: Promise.resolve({ id: "server-a" }) }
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

    const res = await PATCH(request("/api/servers/server-a/messages/msg-1", "PATCH", { content: "Hej då" }), {
      params: Promise.resolve({ id: "server-a", messageId: "msg-1" }),
    });

    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "message.updated", message: { id: "msg-1", content: "Hej då" } });
    expect(writesSeenAtPublish[0]).toEqual(["message.update"]);
  });

  it("PATCH message: a refused edit publishes nothing", async () => {
    vi.mocked(canEditMessage).mockResolvedValue(false);

    const res = await PATCH(request("/api/servers/server-a/messages/msg-1", "PATCH", { content: "x" }), {
      params: Promise.resolve({ id: "server-a", messageId: "msg-1" }),
    });

    expect(res.status).toBe(403);
    expect(events).toEqual([]);
  });

  it("DELETE message: message.deleted carrying the deleted message, after the delete", async () => {
    vi.mocked(canDeleteMessage).mockResolvedValue(true);
    vi.mocked(prisma.message.delete).mockImplementation((async () => {
      record("message.delete");
      return row;
    }) as never);

    const res = await DELETE_MESSAGE(request("/api/servers/server-a/messages/msg-1", "DELETE"), {
      params: Promise.resolve({ id: "server-a", messageId: "msg-1" }),
    });

    expect(res.status).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "message.deleted", message: { id: "msg-1", content: "Hej" } });
    expect(writesSeenAtPublish[0]).toEqual(["message.delete"]);
  });

  it("DELETE message by a moderator is published the same way", async () => {
    // The route has one delete for the author and for moderation; canDeleteMessage decides, the event is the same.
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ id: "user-moderator" } as never);
    vi.mocked(canDeleteMessage).mockResolvedValue(true);
    vi.mocked(prisma.message.delete).mockResolvedValue(row as never);

    await DELETE_MESSAGE(request("/api/servers/server-a/messages/msg-1", "DELETE"), {
      params: Promise.resolve({ id: "server-a", messageId: "msg-1" }),
    });

    expect(events.map((e) => e.type)).toEqual(["message.deleted"]);
  });

  it("DELETE message: a refused delete publishes nothing", async () => {
    vi.mocked(canDeleteMessage).mockResolvedValue(false);

    const res = await DELETE_MESSAGE(request("/api/servers/server-a/messages/msg-1", "DELETE"), {
      params: Promise.resolve({ id: "server-a", messageId: "msg-1" }),
    });

    expect(res.status).toBe(403);
    expect(prisma.message.delete).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("DELETE message: a failed delete publishes nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(canDeleteMessage).mockResolvedValue(true);
    vi.mocked(prisma.message.delete).mockRejectedValue(new Error("gone"));

    const res = await DELETE_MESSAGE(request("/api/servers/server-a/messages/msg-1", "DELETE"), {
      params: Promise.resolve({ id: "server-a", messageId: "msg-1" }),
    });

    expect(res.status).toBe(500);
    expect(events).toEqual([]);
  });

  it("kick member: member.removed for that user, after the delete", async () => {
    vi.mocked(canKickMember).mockResolvedValue(true);
    vi.mocked(prisma.member.delete).mockImplementation((async () => {
      record("member.delete");
      return { id: "member-bob", userId: "user-bob", serverId: "server-a", role: "GUEST" };
    }) as never);

    const res = await KICK_MEMBER(request("/api/servers/server-a/members/member-bob", "DELETE"), {
      params: Promise.resolve({ id: "server-a", memberId: "member-bob" }),
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([{ type: "member.removed", userId: "user-bob", memberId: "member-bob" }]);
    expect(writesSeenAtPublish[0]).toEqual(["member.delete"]);
  });

  it("kick member: a refused kick publishes nothing", async () => {
    vi.mocked(canKickMember).mockResolvedValue(false);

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
    expect(events).toEqual([{ type: "member.removed", userId: alice.id, memberId: "member-alice" }]);
    expect(inB).toEqual([{ type: "member.removed", userId: alice.id, memberId: "member-alice-b" }]);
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
