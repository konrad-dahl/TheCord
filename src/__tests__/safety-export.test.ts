// @vitest-environment node
// The data export holds what a person did to keep others away: the people they blocked and the reports they filed, and
// nothing about who blocked or reported them. The route is the real one over an in-memory database.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeDirectDb } = await import("./fake-direct-db");
  return { db: createFakeDirectDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", () => {
  const { userBlock, report } = db.prisma;
  return {
    prisma: {
      ...db.prisma,
      user: {
        ...db.prisma.user,
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
          const found = db.users.find((u) => u.id === where.id);
          return found ? { ...found, createdAt: new Date(), termsVersion: null, termsAcceptedAt: null, memberships: [], reactions: [], mentions: [], servers: [] } : null;
        }),
      },
      // The export selects the blocked person's name and the report's server along with the row
      userBlock: {
        ...userBlock,
        findMany: async (args: never) => (await userBlock.findMany(args)).map((row) => ({ ...row, blocked: db.users.find((u) => u.id === row.blockedId) })),
      },
      report: {
        ...report,
        findMany: async (args: never) =>
          (await report.findMany(args)).map((row) => ({ ...row, server: row.serverId ? { id: row.serverId, name: `Server ${row.serverId}` } : null })),
      },
    },
  };
});

import { GET as EXPORT } from "@/app/api/user/export/route";

const exported = async (userId: string) => {
  session.userId = userId;
  const res = await EXPORT(new NextRequest("http://localhost/api/user/export"));
  expect(res.status).toBe(200);
  return res.json();
};

const filed = new Date("2026-12-15T10:00:00Z");
const report = (over: Record<string, unknown>) =>
  db.moderation.reports.push({ id: `r${db.moderation.reports.length + 1}`, createdAt: filed, handledAt: null, handledById: null, serverId: null, note: null, targetMessageId: null, targetDirectMessageId: null, targetUserId: null, targetText: null, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.moderation.blocks.length = 0;
  db.moderation.reports.length = 0;
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", "Carla");
  db.moderation.blocks.push({ id: "b1", blockerId: "alice", blockedId: "bob", createdAt: filed }, { id: "b2", blockerId: "carla", blockedId: "alice", createdAt: filed });
  report({ id: "r1", reporterId: "alice", targetUserId: "bob", targetMessageId: "m1", targetText: "an unkind message", serverId: "s1", reason: "HARASSMENT", note: "again today" });
  report({ id: "r2", reporterId: "alice", targetUserId: "carla", targetDirectMessageId: "dm1", targetText: "a private threat", reason: "THREATS", handledAt: new Date("2026-12-16T08:00:00Z"), handledById: "sam" });
  report({ id: "r3", reporterId: "alice", targetUserId: "bob", serverId: "s1", reason: "SPAM" });
  // Reports about Alice, and one by Carla, are not Alice's to read
  report({ id: "r4", reporterId: "bob", targetUserId: "alice", targetMessageId: "m2", targetText: "bob reports alice", serverId: "s1", reason: "OTHER", note: "bob's own line" });
  report({ id: "r5", reporterId: "carla", targetUserId: "alice", targetDirectMessageId: "dm2", targetText: "carla reports alice", reason: "HATE" });
});

describe("the export of blocks and reports", () => {
  it("holds the people the person blocked, by display name and time, and nobody who blocked them", async () => {
    const data = await exported("alice");
    expect(data.blocks).toEqual([{ name: "Bob", blockedAt: filed.toISOString() }]);
    expect(JSON.stringify(data)).not.toContain("Carla");
  });

  it("holds the reports the person filed: reason, their line, the kind, the server, the time and whether it is handled", async () => {
    const data = await exported("alice");
    expect(data.reports).toEqual([
      { kind: "message", reason: "HARASSMENT", note: "again today", serverId: "s1", serverName: "Server s1", reportedAt: filed.toISOString(), handled: false },
      { kind: "message", reason: "THREATS", note: null, serverId: null, serverName: null, reportedAt: filed.toISOString(), handled: true },
      { kind: "user", reason: "SPAM", note: null, serverId: "s1", serverName: "Server s1", reportedAt: filed.toISOString(), handled: false },
    ]);
  });

  it("never names who or what was reported, and holds no report about the person", async () => {
    const text = JSON.stringify(await exported("alice"));
    for (const secret of ["an unkind message", "a private threat", "bob reports alice", "carla reports alice", "bob's own line", "targetUserId", "handledBy", "sam"]) {
      expect(text).not.toContain(secret);
    }
    expect((await exported("alice")).reports).toHaveLength(3);
  });

  it("holds each person's own and no one else's", async () => {
    const bob = await exported("bob");
    expect(bob.blocks).toEqual([]);
    expect(bob.reports).toEqual([{ kind: "message", reason: "OTHER", note: "bob's own line", serverId: "s1", serverName: "Server s1", reportedAt: filed.toISOString(), handled: false }]);
    expect((await exported("carla")).blocks).toEqual([{ name: "Alice", blockedAt: filed.toISOString() }]);
  });

  it("is empty lists for a person who blocked and reported nobody, and carries no email address", async () => {
    db.addUser("dora", "Dora");
    const data = await exported("dora");
    expect(data.blocks).toEqual([]);
    expect(data.reports).toEqual([]);
    expect(JSON.stringify(await exported("alice"))).not.toContain("bob@example.test");
  });
});
