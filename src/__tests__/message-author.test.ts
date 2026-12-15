// @vitest-environment node
// A message keeps the account that wrote it (Message.authorUserId) when the membership is removed by a kick or a ban, and
// loses it only when the account is deleted. The list and the search read the author through toPublicMessage and
// toRealtimeMessage; the same rule decides who may edit or remove a message whose membership is gone. The search route
// is covered in search-api.test.ts, the migration's own rules at the bottom of this file.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    member: { findFirst: vi.fn(), findUnique: vi.fn() },
    message: { findUnique: vi.fn() },
  },
}));

import { prisma } from "@/lib/prisma";
import { toPublicMessage } from "@/lib/public-user";
import { toRealtimeMessage } from "@/lib/realtime/message";
import { applyRealtimeEvent } from "@/lib/realtime/merge";
import { getMessageRemoval } from "@/lib/rbac";
import { canEditMessage } from "@/lib/rbac-message-edit";
import { searchRows } from "@/lib/search-db";
import { parseQuery } from "@/lib/search";
import type { ClientMessage } from "@/components/chat/ChatContainer";

const bob = { id: "bob", name: "Bob", email: "bob@example.test", avatarId: null };
const row = (over: Record<string, unknown> = {}) => ({
  id: "m1",
  clientId: "c-1",
  content: "hello",
  status: "SENT",
  sentAt: new Date("2026-12-15T10:00:00Z"),
  sequence: 1,
  memberId: null,
  serverId: "s1",
  channelId: "c1",
  createdAt: new Date("2026-12-15T10:00:00Z"),
  member: null,
  author: null,
  ...over,
});

describe("the author on the wire", () => {
  it("is still there after a kick or a ban (no membership, the account kept), in the list and on the stream", () => {
    const kicked = row({ author: bob });
    expect(toPublicMessage(kicked)).toMatchObject({ memberId: null, member: null, author: { id: "bob", name: "Bob", avatarId: null } });
    expect(toRealtimeMessage(kicked as never)).toMatchObject({ member: null, author: { id: "bob", name: "Bob", avatarId: null } });
  });

  it("is null once the account is deleted, which is what reads \"Deleted user\"", () => {
    expect(toPublicMessage(row())).toMatchObject({ member: null, author: null });
    expect(toRealtimeMessage(row() as never)).toMatchObject({ member: null, author: null });
  });

  it("carries no email address", () => {
    expect(JSON.stringify(toPublicMessage(row({ author: bob })))).not.toContain("@example");
  });

  it("names the author of the original in a reply's quote after a kick", () => {
    const reply = toPublicMessage(row({ replyToId: "m0", replyTo: { id: "m0", content: "first", author: bob, member: null } }));
    expect(reply.replyTo?.author).toEqual({ id: "bob", name: "Bob", avatarId: null });
  });
});

describe("the open list when someone is removed", () => {
  const listed = (over: Partial<ClientMessage> = {}): ClientMessage => ({
    id: "m1",
    clientId: "c-1",
    content: "hello",
    sentAt: "2026-12-15T10:00:00.000Z",
    sequence: 1,
    status: "SENT",
    serverId: "s1",
    channelId: "c1",
    member: { id: "member-bob", role: "GUEST", user: { id: "bob", name: "Bob", avatarId: null } },
    author: { id: "bob", name: "Bob", avatarId: null },
    ...over,
  });

  it("drops the membership of a kicked person's messages and keeps their name", () => {
    const [message] = applyRealtimeEvent([listed()], { type: "member.removed", userId: "bob", memberId: "member-bob" });
    expect(message.member).toBeNull();
    expect(message.author).toEqual({ id: "bob", name: "Bob", avatarId: null });
  });

  it("keeps the name of a message that was only known by its membership", () => {
    const [message] = applyRealtimeEvent([listed({ author: undefined })], { type: "member.removed", userId: "bob", memberId: "member-bob" });
    expect(message.author?.name).toBe("Bob");
  });

  it("takes the name as well when the account was deleted, also from messages whose membership was already gone", () => {
    const earlier = listed({ id: "m0", clientId: "c-0", member: null });
    const result = applyRealtimeEvent([earlier, listed()], { type: "member.removed", userId: "bob", memberId: "member-bob", accountDeleted: true });
    expect(result.map((m) => [m.member, m.author])).toEqual([[null, null], [null, null]]);
  });

  it("leaves other people's messages alone", () => {
    const list = [listed({ id: "m2", clientId: "c-2", member: { id: "member-alice", role: "OWNER", user: { id: "alice", name: "Alice", avatarId: null } }, author: { id: "alice", name: "Alice", avatarId: null } })];
    expect(applyRealtimeEvent(list, { type: "member.removed", userId: "bob", memberId: "member-bob", accountDeleted: true })).toBe(list);
  });
});

describe("who may remove or edit a message after its membership is gone", () => {
  const at = new Date("2026-12-15T09:00:00Z");
  const seat = (userId: string, role: MemberRole) =>
    vi.mocked(prisma.member.findFirst).mockResolvedValue({ id: `member-${userId}`, userId, serverId: "s1", role, createdAt: at, user: { id: userId } } as never);
  const stored = (over: Record<string, unknown>) => vi.mocked(prisma.message.findUnique).mockResolvedValue({ id: "m1", serverId: "s1", channelId: "c1", member: null, memberId: null, authorUserId: null, ...over } as never);

  beforeEach(() => vi.resetAllMocks());

  it("names the kicked author as the target of a moderator's removal, for the moderation log", async () => {
    seat("mod", MemberRole.MODERATOR);
    stored({ authorUserId: "bob" });
    expect(await getMessageRemoval("mod", "m1", "s1")).toEqual({ own: false, authorUserId: "bob" });
  });

  it("names nobody when the account is deleted, and still lets a moderator remove it", async () => {
    seat("mod", MemberRole.MODERATOR);
    stored({});
    expect(await getMessageRemoval("mod", "m1", "s1")).toEqual({ own: false, authorUserId: null });
  });

  it("refuses a guest, who may remove nobody else's message", async () => {
    seat("carla", MemberRole.GUEST);
    stored({ authorUserId: "bob" });
    expect(await getMessageRemoval("carla", "m1", "s1")).toBeNull();
  });

  it("keeps the ladder for an author who still has the membership", async () => {
    seat("mod", MemberRole.MODERATOR);
    stored({ authorUserId: "owner", member: { id: "member-owner", userId: "owner", role: MemberRole.OWNER } });
    expect(await getMessageRemoval("mod", "m1", "s1")).toBeNull();
  });

  it("lets a person who came back remove and edit what they wrote before they were removed, and nobody else edit it", async () => {
    seat("bob", MemberRole.GUEST);
    stored({ authorUserId: "bob" });
    expect(await getMessageRemoval("bob", "m1", "s1")).toEqual({ own: true, authorUserId: "bob" });
    expect(await canEditMessage("bob", "m1", "s1")).toBe(true);
    expect(await canEditMessage("mod", "m1", "s1")).toBe(false);
  });

  it("lets nobody edit a message whose account is deleted", async () => {
    stored({});
    expect(await canEditMessage("bob", "m1", "s1")).toBe(false);
  });
});

describe("the search filter on the author", () => {
  it("matches the account on the message, not a membership, so a removed person's messages are found", async () => {
    const queryRaw = vi.fn(async () => []);
    await searchRows({ $queryRaw: queryRaw } as never, { serverId: "s1", channelIds: ["c1"], query: parseQuery("stove")!, from: "bob" });
    const call = JSON.stringify(queryRaw.mock.calls[0]);
    expect(call).toContain(String.raw`m.\"authorUserId\" = `);
    expect(call).not.toContain("SELECT id FROM");
    expect(call).toContain('"bob"');
  });
});

describe("the migration", () => {
  const migrations = join(__dirname, "../../prisma/migrations");
  const name = readdirSync(migrations).find((entry) => entry.endsWith("_message_author_user"))!;
  const sql = readFileSync(join(migrations, name, "migration.sql"), "utf8");
  const statements = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");

  it("adds one nullable column, so the running version is untouched", () => {
    expect(statements).toContain('ALTER TABLE "Message" ADD COLUMN "authorUserId" TEXT;');
    expect(statements.match(/ADD COLUMN/g)).toHaveLength(1);
    expect(statements).not.toMatch(/\bDROP\b|TRUNCATE|DELETE FROM|ADD COLUMN[^;]*NOT NULL/i);
    expect(statements).not.toMatch(/^\s*(BEGIN|COMMIT);/im);
    expect(statements).toContain("SET LOCAL lock_timeout = '5s'");
  });

  it("fills the column from Member.userId for the messages that exist", () => {
    expect(statements).toMatch(/UPDATE "Message" SET "authorUserId" = "Member"."userId"\s+FROM "Member"\s+WHERE "Message"."memberId" = "Member".id AND "Message"."authorUserId" IS NULL/);
  });

  it("fills it for a message the running version inserts before the swap", () => {
    expect(statements).toContain('BEFORE INSERT ON "Message"');
    expect(statements).toMatch(/NEW\."authorUserId" IS NULL AND NEW\."memberId" IS NOT NULL/);
  });

  it("anonymises on the deletion of the account: the foreign key sets the column to null", () => {
    expect(statements).toContain('FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL');
    expect(schema).toMatch(/author\s+User\?\s+@relation\("MessageAuthor", fields: \[authorUserId\], references: \[id\], onDelete: SetNull\)/);
  });
});
