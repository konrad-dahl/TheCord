// @vitest-environment node
// Reactions, replies and edits as personal data and as a live feed: the export names the person's reactions and what
// each of their messages answers, the schema and the migration remove a person's reactions with them and detach the
// replies of a deleted original, the policy and docs/privacy-and-data.md say so, and the stream carries the events in their public shape.
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";
import { publish, type RealtimeEvent } from "@/lib/realtime/bus";

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  return {
    getAuthenticatedUser,
    getVerifiedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }),
    getAcceptedUser: async () => ({ user: { id: "u-me" }, refusal: null }),
  };
});
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn(async () => ({ id: "member-me" })) }));
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels(["c-general"]));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", async () => ({ prisma: { ...(await import("./fake-account-records")).createAccountRecords().models, user: { findUnique: vi.fn() }, message: { findMany: vi.fn(async () => []) }, directMessage: { findMany: vi.fn(async () => []) }, attachment: { findMany: vi.fn(async () => []) }, ban: { findMany: vi.fn(async () => []) }, userBlock: { findMany: vi.fn(async () => []) }, report: { findMany: vi.fn(async () => []) }, timeout: { findMany: vi.fn(async () => []) }, auditEntry: { findMany: vi.fn(async () => []) } } }));

import { getAuthenticatedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { GET as EXPORT } from "@/app/api/user/export/route";
import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";

const at = new Date("2026-12-14T09:00:00Z");

describe("GET /api/user/export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ id: "u-me", email: "me@example.test", name: "Me" } as never);
    vi.mocked(prisma.message.findMany).mockResolvedValue(authored as never);
  });

  // The messages the person wrote, found by their author and not through the membership
  const authored = [
    { id: "msg-1", content: "Answering", sentAt: at, replyToId: "msg-0", editedAt: new Date("2026-12-14T09:30:00Z"), channelId: "c-general", channel: { name: "general", isPrivate: false }, serverId: "s1", server: { name: "Crew" } },
    { id: "msg-2", content: "Plain", sentAt: at, replyToId: null, editedAt: null, channelId: "c-general", channel: { name: "general", isPrivate: false }, serverId: "s1", server: { name: "Crew" } },
  ];

  const stored = {
    id: "u-me",
    email: "me@example.test",
    name: "Me",
    createdAt: at,
    termsVersion: null,
    termsAcceptedAt: null,
    servers: [],
    mentions: [],
    reactions: [
      { emoji: "👍", messageId: "msg-9", createdAt: new Date("2026-12-14T10:00:00Z") },
      { emoji: "👩‍💻", messageId: "msg-4", createdAt: new Date("2026-12-14T11:00:00Z") },
    ],
    memberships: [
      {
        id: "m1",
        role: MemberRole.GUEST,
        createdAt: at,
        server: { id: "s1", name: "Crew", createdAt: at },
        reads: [],
      },
    ],
  };

  const exported = async () => (await EXPORT(new NextRequest("http://localhost/api/user/export"))).json();

  it("includes the person's reactions: the emoji, the message id and the time", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stored as never);
    const body = await exported();
    expect(body.reactions).toEqual([
      { emoji: "👍", messageId: "msg-9", createdAt: "2026-12-14T10:00:00.000Z" },
      { emoji: "👩‍💻", messageId: "msg-4", createdAt: "2026-12-14T11:00:00.000Z" },
    ]);
  });

  it("gives each message its id and what it answers, and when it was edited", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stored as never);
    const { messages } = await exported();
    expect(messages).toEqual([
      expect.objectContaining({ id: "msg-1", replyToId: "msg-0", editedAt: "2026-12-14T09:30:00.000Z", content: "Answering" }),
      expect.objectContaining({ id: "msg-2", replyToId: null, editedAt: null }),
    ]);
  });

  it("gives a person with no reactions an empty list", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...stored, reactions: [] } as never);
    expect((await exported()).reactions).toEqual([]);
  });

  it("asks the database for the person's own reactions and the reply column of their messages", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stored as never);
    await exported();
    const include = vi.mocked(prisma.user.findUnique).mock.calls[0][0]!.include as Record<string, unknown>;
    expect(JSON.stringify(include.reactions)).toContain("emoji");
    expect(JSON.stringify(vi.mocked(prisma.message.findMany).mock.calls[0][0]!.select)).toContain("replyToId");
  });

  it("holds no email address but the person's own", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stored as never);
    const text = JSON.stringify(await exported());
    expect(text.match(/[\w.-]+@[\w.-]+/g)).toEqual(["me@example.test"]);
  });
});

describe("what deletion removes", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const model = (name: string) => schema.match(new RegExp(`model ${name} \\{[\\s\\S]*?\\n\\}`))![0];
  const sql = readFileSync("prisma/migrations/20261214180000_add_replies_reactions_and_edited_at/migration.sql", "utf8");

  it("removes a person's reactions with the account, and a message's with the message", () => {
    const reaction = model("Reaction");
    expect(reaction).toMatch(/user\s+User\s+@relation\(.*onDelete: Cascade\)/);
    expect(reaction).toMatch(/message\s+Message\s+@relation\(.*onDelete: Cascade\)/);
    expect(model("User")).toMatch(/reactions\s+Reaction\[\]/);
  });

  it("makes a person's reaction with an emoji on a message unique", () => {
    expect(model("Reaction")).toContain("@@unique([messageId, userId, emoji])");
    expect(sql).toContain('CREATE UNIQUE INDEX "Reaction_messageId_userId_emoji_key" ON "Reaction"("messageId", "userId", "emoji")');
  });

  it("sets a reply's link to null when its original is deleted, and keeps the reply", () => {
    expect(model("Message")).toMatch(/replyTo\s+Message\?\s+@relation\("Replies", fields: \[replyToId\], references: \[id\], onDelete: SetNull\)/);
    expect(sql).toMatch(/Message_replyToId_fkey[^;]*ON DELETE SET NULL/);
  });

  it("has the migration add the columns and the table with the same cascades", () => {
    for (const constraint of ["Reaction_messageId_fkey", "Reaction_userId_fkey"]) {
      expect(sql).toMatch(new RegExp(`${constraint}[^;]*ON DELETE CASCADE`));
    }
    expect(sql).toContain('"editedAt" TIMESTAMP(3)');
    expect(sql).toContain('"replyToId" TEXT');
    expect(sql).toMatch(/"replyToDeleted" BOOLEAN NOT NULL DEFAULT false/);
  });

  it("changes no existing row: the columns are empty or false for every message already there", () => {
    expect(sql).not.toMatch(/^(UPDATE|DELETE FROM|DROP) /m);
  });
});

describe("the privacy policy and the privacy page of the docs", () => {
  const text = (doc: LegalDoc) => JSON.stringify(doc.sections);

  it.each([
    ["en", /Reactions:/, /reactions \(the emoji, the message and the time\)/, /your reactions/],
    ["sv", /Reaktioner:/, /reaktioner \(emojin, meddelandet och tidpunkten\)/, /dina reaktioner/],
  ] as [Lang, RegExp, RegExp, RegExp][])("names reactions among the stored data, the export and the deletion, in %s", (lang, retention, exportText, deletion) => {
    const policy = text(dictionary[lang].privacy);
    expect(policy).toMatch(retention);
    expect(policy).toMatch(exportText);
    expect(policy).toMatch(deletion);
  });

  it.each(["en", "sv"] as Lang[])("says that other members see who reacted, and that a reply links to its original, in %s", (lang) => {
    const policy = text(dictionary[lang].privacy);
    expect(policy).toMatch(lang === "en" ? /names of the people who used it/ : /namnen på dem som har använt den/);
    expect(policy).toMatch(lang === "en" ? /link to the message it answers/ : /länk till meddelandet det svarar på/);
  });

  it("says the same in docs/privacy-and-data.md", () => {
    const readme = readFileSync("docs/privacy-and-data.md", "utf8");
    const section = readme.slice(readme.indexOf("## Privacy and data"), readme.indexOf("## Guidelines, reporting"));
    expect(section).toContain("Reaction");
    expect(section).toContain("replyToId");
  });
});

describe("the stream", () => {
  const decoder = new TextDecoder();

  async function nextFrame(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("the stream ended");
      const chunk = decoder.decode(value);
      if (chunk.startsWith("event:")) return chunk;
    }
  }

  it("carries reaction.added and reaction.removed to every member, as named events with the public shape", async () => {
    const abort = new AbortController();
    const response = await STREAM(new NextRequest("http://localhost/api/servers/s9/stream", { signal: abort.signal }), { params: Promise.resolve({ id: "s9" }) });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();

    const reaction = { messageId: "m1", channelId: "c1", emoji: "👍", user: { id: "bob", name: "Bob" } };
    publish("s9", { type: "reaction.added", ...reaction, audience: null });
    publish("s9", { type: "reaction.removed", ...reaction, audience: null });

    const first = await nextFrame(reader);
    expect(first).toBe(`event: reaction.added\ndata: ${JSON.stringify({ type: "reaction.added", ...reaction })}\n\n`);
    const second = await nextFrame(reader);
    expect(second.startsWith("event: reaction.removed\n")).toBe(true);
    expect(`${first}${second}`).not.toMatch(/@/);

    abort.abort();
    await reader.cancel();
  });

  it("does not hold a reaction back from the person who made it: it is not a single-person event", async () => {
    const event: RealtimeEvent = { type: "reaction.added", messageId: "m1", channelId: "c1", emoji: "🎉", user: { id: "u-me", name: "Me" }, audience: null };
    const abort = new AbortController();
    const response = await STREAM(new NextRequest("http://localhost/api/servers/s9/stream", { signal: abort.signal }), { params: Promise.resolve({ id: "s9" }) });
    const reader = response.body!.getReader();
    publish("s9", event);
    expect(await nextFrame(reader)).toContain("event: reaction.added");
    abort.abort();
    await reader.cancel();
  });
});
