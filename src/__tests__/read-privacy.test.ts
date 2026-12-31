// @vitest-environment node
// Read markers as personal data: the export names the old ones, the policy in both languages and docs/privacy-and-data.md say what they
// are for, and the schema removes them with the person.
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
    attachment: { findMany: vi.fn(async () => []) },
    ban: { findMany: vi.fn(async () => []) },
    userBlock: { findMany: vi.fn(async () => []) },
    report: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    auditEntry: { findMany: vi.fn(async () => []) },
    timeout: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  },
}));

import { getAuthenticatedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { GET as EXPORT } from "@/app/api/user/export/route";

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
    memberships: [
      {
        id: "m1",
        role: MemberRole.GUEST,
        createdAt: at,
        server: { id: "s1", name: "Crew", createdAt: at },
        reads: [
          { lastReadAt: new Date("2026-12-14T10:00:00Z"), channelId: "c-general", channel: { name: "general" } },
          { lastReadAt: new Date("2026-12-14T11:30:00Z"), channelId: "c-gear", channel: { name: "gear" } },
        ],
      },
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

  it("asks the database for them", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stored as never);
    await EXPORT(new NextRequest("http://localhost/api/user/export"));
    const include = vi.mocked(prisma.user.findUnique).mock.calls[0][0]!.include as Record<string, unknown>;
    expect(JSON.stringify(include.memberships)).toContain('"reads"');
  });

  it("gives a person with no markers an empty list", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      ...stored,
      memberships: [{ ...stored.memberships[0], reads: [] }],
    } as never);
    const body = await (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json();
    expect(body.readMarkers).toEqual([]);
  });
});

describe("account deletion", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const model = (name: string) => schema.match(new RegExp(`model ${name} \\{[\\s\\S]*?\\n\\}`))![0];

  it("removes the read markers through cascade deletes", () => {
    const read = model("ChannelRead");
    expect(read).toMatch(/member\s+Member\s+@relation\(.*onDelete: Cascade\)/);
    expect(read).toMatch(/channel\s+Channel\s+@relation\(.*onDelete: Cascade\)/);
    expect(read).toContain("@@unique([memberId, channelId])");
  });

  it("is built by the migration with the same cascades", () => {
    const sql = readFileSync("prisma/migrations/20261214150000_add_read_markers_and_mentions/migration.sql", "utf8");
    for (const constraint of ["ChannelRead_memberId_fkey", "ChannelRead_channelId_fkey"]) {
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
