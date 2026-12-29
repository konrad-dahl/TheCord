// @vitest-environment node
// The data export holds every message the person wrote, also in a server they were kicked or banned from or left. The
// kick, the ban and the leave are the real routes, over the in-memory social database: each removes the membership and,
// as the database does, clears the message's link to it (Message.memberId), and leaves the author on the message. The
// export is the real route and finds the messages by that author.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => {
  const find = () => db.users.find((u) => u.id === session.userId) ?? null;
  return {
    getAcceptedUser: async () => ({ user: find(), refusal: null }),
    getVerifiedUser: async () => ({ user: find(), refusal: null }),
    getAuthenticatedUser: async () => find(),
  };
});
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", () => {
  const server = (id: string) => db.servers.find((s) => s.id === id);
  const channel = (id: string) => db.channels.find((c) => c.id === id)!;
  return {
    prisma: {
      ...db.prisma,
      // What the export reads that the social database does not hold: the person with their memberships, and the messages
      // they wrote found by the author on the message (the membership is not asked)
      user: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          const user = db.users.find((u) => u.id === where.id);
          if (!user) return null;
          return {
            ...user,
            createdAt: new Date("2026-12-01T00:00:00Z"),
            termsVersion: null,
            termsAcceptedAt: null,
            memberships: db.members
              .filter((m) => m.userId === where.id)
              .map((m) => ({ ...m, server: server(m.serverId), notifications: [], reads: [] })),
            reactions: [],
            mentions: [],
            servers: db.servers
              .filter((s) => s.ownerId === where.id)
              .map((s) => ({ ...s, _count: { members: db.members.filter((m) => m.serverId === s.id).length, messages: db.messages.filter((m) => m.serverId === s.id).length } })),
          };
        },
      },
      message: {
        ...db.prisma.message,
        findMany: async ({ where }: { where: { authorUserId?: string } }) =>
          db.messages
            .filter((m) => m.authorUserId === where.authorUserId)
            .map((m) => ({ ...m, server: { name: server(m.serverId)!.name }, channel: { name: channel(m.channelId).name, isPrivate: channel(m.channelId).isPrivate } })),
      },
      directMessage: { findMany: async () => [] },
      attachment: { findMany: async () => [] },
    },
  };
});

import { DELETE as KICK_OR_LEAVE } from "@/app/api/servers/[id]/members/[memberId]/route";
import { POST as BAN } from "@/app/api/servers/[id]/members/[memberId]/ban/route";
import { GET as EXPORT } from "@/app/api/user/export/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const memberRow = (userId: string, serverId = "s1") => `member-${userId}-${serverId}`;
const as = (userId: string) => {
  session.userId = userId;
};
const kick = async (actor: string, target: string) => {
  as(actor);
  const res = await KICK_OR_LEAVE(
    new NextRequest("http://localhost/api", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Off topic" }) }),
    ctx({ id: "s1", memberId: memberRow(target) }),
  );
  expect(res.status).toBe(200);
};
const leave = async (userId: string) => {
  as(userId);
  const res = await KICK_OR_LEAVE(new NextRequest("http://localhost/api", { method: "DELETE" }), ctx({ id: "s1", memberId: memberRow(userId) }));
  expect(res.status).toBe(200);
};
const ban = async (actor: string, target: string) => {
  as(actor);
  const res = await BAN(
    new NextRequest("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Spam" }) }),
    ctx({ id: "s1", memberId: memberRow(target) }),
  );
  expect(res.status).toBe(200);
};
const exportOf = async (userId: string) => {
  as(userId);
  const res = await EXPORT(new NextRequest("http://localhost/api/user/export"));
  expect(res.status).toBe(200);
  return res.json();
};

const mine = (body: { messages: { content: string }[] }) => body.messages.map((m) => m.content);

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  for (const id of ["alice", "carla", "bob", "dmitri", "erin", "fay"]) db.addUser(id, id);
  db.addServer("s1", "alice");
  db.addServer("s2", "alice");
  db.addChannel("c1", "s1");
  db.addChannel("c2", "s2");
  db.join("alice", "s1", "OWNER");
  db.join("carla", "s1", "MODERATOR");
  db.join("alice", "s2", "OWNER");
  for (const id of ["bob", "dmitri", "erin", "fay"]) db.join(id, "s1", "GUEST");
  for (const id of ["bob", "dmitri", "erin", "fay"]) {
    db.post("c1", id, `${id} one`);
    db.post("c1", id, `${id} two`);
  }
  db.post("c1", "alice", "from the owner");
  // bob also writes in s2, where he stays
  db.join("bob", "s2", "GUEST");
  db.post("c2", "bob", "bob in the other server");
});

describe("the export of a person who was removed from a server", () => {
  it("still holds their messages from the server after a kick", async () => {
    await kick("carla", "bob");
    // The database cleared the link to the membership, and left the author
    expect(db.messages.filter((m) => m.authorUserId === "bob" && m.serverId === "s1").every((m) => m.memberId === null)).toBe(true);
    const body = await exportOf("bob");
    expect(body.memberships.map((m: { serverId: string }) => m.serverId)).toEqual(["s2"]);
    expect(mine(body)).toEqual(["bob one", "bob two", "bob in the other server"]);
    expect(body.messages[0]).toMatchObject({ serverId: "s1", serverName: "s1", channelName: "c1" });
  });

  it("still holds their messages from the server after a ban", async () => {
    await ban("carla", "dmitri");
    const body = await exportOf("dmitri");
    expect(body.memberships).toEqual([]);
    expect(mine(body)).toEqual(["dmitri one", "dmitri two"]);
    expect(body.messages.every((m: { serverId: string; serverName: string }) => m.serverId === "s1" && m.serverName === "s1")).toBe(true);
    // The ban itself is in the file too, under the moderation that concerns the person
    expect(body.moderation.bans).toEqual([expect.objectContaining({ serverId: "s1", reason: "Spam" })]);
  });

  it("still holds their messages from the server after they leave", async () => {
    await leave("erin");
    const body = await exportOf("erin");
    expect(body.memberships).toEqual([]);
    expect(mine(body)).toEqual(["erin one", "erin two"]);
  });

  it("holds nobody else's messages, in any of the three cases, and none for a person who wrote nothing", async () => {
    await kick("carla", "bob");
    await ban("carla", "dmitri");
    await leave("erin");
    for (const [who, text] of [["bob", "dmitri"], ["dmitri", "erin"], ["erin", "fay"]] as const) {
      const all = JSON.stringify(await exportOf(who));
      expect(all).not.toContain(`${text} one`);
      expect(all).not.toContain("from the owner");
    }
    expect(mine(await exportOf("carla"))).toEqual([]);
  });
});

describe("messageCount", () => {
  it("counts the person's own messages in each server they are in, and not other people's", async () => {
    const body = await exportOf("bob");
    expect(Object.fromEntries(body.memberships.map((m: { serverId: string; messageCount: number }) => [m.serverId, m.messageCount]))).toEqual({ s1: 2, s2: 1 });
    expect(body.messages).toHaveLength(3);
  });

  it("does not count the messages kept from a server the person left, in the servers they are still in", async () => {
    await kick("carla", "bob");
    const body = await exportOf("bob");
    expect(body.memberships).toEqual([expect.objectContaining({ serverId: "s2", messageCount: 1 })]);
    // The messages of the server they left are all in the file all the same
    expect(body.messages.filter((m: { serverId: string }) => m.serverId === "s1")).toHaveLength(2);
  });

  it("is the count of the file's messages for the server of a person who stayed", async () => {
    await kick("carla", "bob");
    const body = await exportOf("fay");
    expect(body.memberships).toEqual([expect.objectContaining({ serverId: "s1", messageCount: 2 })]);
    expect(body.messages).toHaveLength(2);
  });

  it("keeps a server owner's own count to what the owner wrote, while the server's count stays everyone's", async () => {
    const body = await exportOf("alice");
    expect(body.memberships.find((m: { serverId: string }) => m.serverId === "s1")).toMatchObject({ messageCount: 1 });
    expect(body.ownedServers.find((s: { id: string }) => s.id === "s1")).toMatchObject({ messageCount: 9 });
  });
});
