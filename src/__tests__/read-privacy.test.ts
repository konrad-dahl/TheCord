// @vitest-environment node
// Read markers and mentions as personal data: the export names them, the policy in both languages and docs/privacy-and-data.md say
// what they are for, the schema removes them with the person, and an edit rewrites a message's mentions.
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  return {
    getAuthenticatedUser,
    getVerifiedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }),
    getAcceptedUser: async () => ({ user: { id: "u-me" }, refusal: null }),
  };
});
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels(["c-general", "c-gear"]));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", async () => ({
  prisma: {
    ...(await import("./fake-account-records")).createAccountRecords().models,
    user: { findUnique: vi.fn() },
    server: { findUnique: vi.fn(async () => ({ e2eeEnabledAt: null })) },
    directMessage: { findMany: vi.fn(async () => []) },
    attachment: { findMany: vi.fn(async () => []) },
    ban: { findMany: vi.fn(async () => []) },
    userBlock: { findMany: vi.fn(async () => []) },
    report: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    auditEntry: { findMany: vi.fn(async () => []) },
    member: { findMany: vi.fn() },
    channel: { findFirst: vi.fn(async () => ({ id: "c1" })) },
    message: { update: vi.fn(), findMany: vi.fn(async () => []) },
    timeout: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  },
}));
vi.mock("@/lib/rbac-message-edit", () => ({ canEditMessage: vi.fn(async () => true) }));
vi.mock("@/lib/rbac", () => ({ getMessageRemoval: vi.fn(), canPost: vi.fn(async () => true) }));

import { getAuthenticatedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { GET as EXPORT } from "@/app/api/user/export/route";
import { PATCH as EDIT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";

const at = new Date("2026-12-14T09:00:00Z");

describe("GET /api/user/export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ id: "u-me", email: "me@example.test", name: "Me" } as never);
  });

  const stored = {
    id: "u-me",
    email: "me@example.test",
    name: "Me",
    createdAt: at,
    termsVersion: null,
    termsAcceptedAt: null,
    servers: [],
    reactions: [],
    memberships: [
      {
        id: "m1",
        role: MemberRole.GUEST,
        createdAt: at,
        server: { id: "s1", name: "Crew", createdAt: at },
        messages: [],
        reads: [
          { lastReadAt: new Date("2026-12-14T10:00:00Z"), channelId: "c-general", channel: { name: "general" } },
          { lastReadAt: new Date("2026-12-14T11:30:00Z"), channelId: "c-gear", channel: { name: "gear" } },
        ],
      },
    ],
    mentions: [
      { message: { sentAt: new Date("2026-12-14T12:00:00Z"), channelId: "c-gear", channel: { name: "gear" }, server: { id: "s1", name: "Crew" } } },
      { message: { sentAt: new Date("2026-12-14T10:30:00Z"), channelId: "c-general", channel: { name: "general" }, server: { id: "s1", name: "Crew" } } },
    ],
  };

  it("includes the read markers with the channel name and the time", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stored as never);
    const body = await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json();
    expect(body.readMarkers).toEqual([
      { serverId: "s1", serverName: "Crew", channelName: "general", lastReadAt: "2026-12-14T10:00:00.000Z" },
      { serverId: "s1", serverName: "Crew", channelName: "gear", lastReadAt: "2026-12-14T11:30:00.000Z" },
    ]);
  });

  it("includes the mentions of the person, oldest first, with where and when and nothing of what was written", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stored as never);
    const body = await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json();
    expect(body.mentions).toEqual([
      { serverId: "s1", serverName: "Crew", channelName: "general", sentAt: "2026-12-14T10:30:00.000Z" },
      { serverId: "s1", serverName: "Crew", channelName: "gear", sentAt: "2026-12-14T12:00:00.000Z" },
    ]);
  });

  it("asks the database for both", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stored as never);
    await EXPORT(new NextRequest("http://localhost/api/user/export"));
    const include = vi.mocked(prisma.user.findUnique).mock.calls[0][0]!.include as Record<string, unknown>;
    expect(include.mentions).toBeDefined();
    expect(JSON.stringify(include.memberships)).toContain('"reads"');
  });

  it("gives a person with no markers and no mentions empty lists", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      ...stored,
      memberships: [{ ...stored.memberships[0], reads: [] }],
      mentions: [],
      reactions: [],
    } as never);
    const body = await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json();
    expect(body.readMarkers).toEqual([]);
    expect(body.mentions).toEqual([]);
  });
});

describe("account deletion", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const model = (name: string) => schema.match(new RegExp(`model ${name} \\{[\\s\\S]*?\\n\\}`))![0];

  it("removes the read markers and the mentions through cascade deletes", () => {
    const read = model("ChannelRead");
    expect(read).toMatch(/member\s+Member\s+@relation\(.*onDelete: Cascade\)/);
    expect(read).toMatch(/channel\s+Channel\s+@relation\(.*onDelete: Cascade\)/);
    expect(read).toContain("@@unique([memberId, channelId])");
    const mention = model("Mention");
    expect(mention).toMatch(/user\s+User\s+@relation\(.*onDelete: Cascade\)/);
    expect(mention).toMatch(/message\s+Message\s+@relation\(.*onDelete: Cascade\)/);
  });

  it("is built by the migration with the same cascades", () => {
    const sql = readFileSync("prisma/migrations/20261214150000_add_read_markers_and_mentions/migration.sql", "utf8");
    for (const constraint of ["ChannelRead_memberId_fkey", "ChannelRead_channelId_fkey", "Mention_messageId_fkey", "Mention_userId_fkey"]) {
      expect(sql).toMatch(new RegExp(`${constraint}[^;]*ON DELETE CASCADE`));
    }
    expect(sql).toContain('CREATE UNIQUE INDEX "ChannelRead_memberId_channelId_key"');
  });
});

describe("the privacy policy and the privacy page of the docs", () => {
  const text = (doc: LegalDoc) => JSON.stringify(doc.sections);
  const langs: [Lang, RegExp, RegExp][] = [
    ["en", /Read markers/, /to show what is new to you|show what is new/],
    ["sv", /Läsmarkörer/, /visa vad som är nytt/],
  ];

  it.each(langs)("names the read markers among the stored data, with the reason, in %s", (lang, name, reason) => {
    const policy = text(dictionary[lang].privacy);
    expect(policy).toMatch(name);
    expect(policy).toMatch(reason);
  });

  it.each(["en", "sv"] as Lang[])("names the markers in the export and in the deletion, in %s", (lang) => {
    const policy = text(dictionary[lang].privacy);
    expect(policy.match(lang === "en" ? /read markers/gi : /läsmarkörer/gi)!.length).toBeGreaterThanOrEqual(4);
  });

  it("says the same in docs/privacy-and-data.md", () => {
    const readme = readFileSync("docs/privacy-and-data.md", "utf8");
    const section = readme.slice(readme.indexOf("## Privacy and data"), readme.indexOf("## Guidelines, reporting"));
    expect(section).toContain("ChannelRead");
    expect(section).toMatch(/to show what is new/);
  });
});

describe("PATCH a message", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.member.findMany).mockResolvedValue([{ userId: "u-bob" }, { userId: "u-me" }] as never);
    vi.mocked(prisma.message.update).mockResolvedValue({
      id: "msg1",
      clientId: "c1",
      content: "x",
      status: "SENT",
      sentAt: at,
      sequence: 1,
      serverId: "s1",
      channelId: "c1",
      createdAt: at,
      member: null,
    } as never);
  });

  const edit = (content: string) =>
    EDIT(
      new NextRequest("http://localhost/api", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content }),
      }),
      { params: Promise.resolve({ id: "s1", channelId: "c1", messageId: "msg1" }) },
    );

  it("replaces the mention rows with those of the new text and keeps tokens of members only", async () => {
    expect((await edit("<@u-bob> and <@u-ghost>")).status).toBe(200);
    const data = vi.mocked(prisma.message.update).mock.calls[0][0].data as { content: string; mentions: unknown };
    expect(data.content).toBe("<@u-bob> and @u-ghost");
    expect(data.mentions).toEqual({ deleteMany: {}, create: [{ userId: "u-bob" }] });
  });

  it("drops every row when the new text mentions nobody", async () => {
    await edit("no mentions now");
    const data = vi.mocked(prisma.message.update).mock.calls[0][0].data as { mentions: unknown };
    expect(data.mentions).toEqual({ deleteMany: {}, create: [] });
    expect(prisma.member.findMany).not.toHaveBeenCalled();
  });
});
