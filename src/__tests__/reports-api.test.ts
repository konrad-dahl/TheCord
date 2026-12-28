// @vitest-environment node
// Reports through the real routes over an in-memory database: filing a report of a message, a direct message or a person,
// where each one lands, and who can read or close it. The matrix at the end is the one the card asks to prove: a report is
// visible only to those allowed to see it (the owner and the moderators of its server, the site's owner for a report outside
// any server), and never to the reported person, whatever their role.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSafetyTables, matchRow } = await import("./fake-safety-db");
  const safety = createFakeSafetyTables();
  type Row = Record<string, unknown>;
  const users: { id: string; name: string; email: string; clerkId: string; orphanedAt?: Date | null }[] = [];
  const members: { id: string; userId: string; serverId: string; role: string }[] = [];
  const channels: { id: string; serverId: string; isPrivate: boolean }[] = [];
  const messages: { id: string; content: string; serverId: string; channelId: string; authorId: string | null }[] = [];
  const conversations: { id: string; userOneId: string; userTwoId: string }[] = [];
  const directMessages: { id: string; content: string; authorId: string | null; conversationId: string }[] = [];
  const user = (id: unknown) => users.find((u) => u.id === id) ?? null;

  const prisma = {
    ...safety.models,
    report: {
      ...safety.models.report,
      // The queue selects the people along with the row
      findMany: async (args: { where?: Row; take?: number }) =>
        (await safety.models.report.findMany(args)).map((r) => ({
          ...r,
          reporter: user(r.reporterId),
          handledBy: user(r.handledById),
          targetUser: user(r.targetUserId),
        })),
    },
    member: {
      findFirst: async ({ where }: { where: Row }) => members.find((m) => matchRow(where, m)) ?? null,
      findMany: async ({ where }: { where: Row }) => members.filter((m) => matchRow(where, m)),
    },
    channel: { findFirst: async ({ where }: { where: Row }) => channels.find((c) => matchRow(where, c)) ?? null },
    channelMember: { findUnique: async () => null },
    message: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const m = messages.find((row) => row.id === where.id);
        if (!m) return null;
        const member = members.find((x) => x.userId === m.authorId && x.serverId === m.serverId);
        return { ...m, authorUserId: m.authorId, member: member ? { userId: member.userId } : null };
      },
    },
    conversation: {
      findFirst: async ({ where }: { where: Row }) => conversations.find((c) => matchRow(where, c)) ?? null,
    },
    directMessage: {
      findFirst: async ({ where }: { where: { id: string; conversation: { OR: Row[] } } }) => {
        const m = directMessages.find((row) => row.id === where.id);
        const c = m && conversations.find((x) => x.id === m.conversationId);
        return m && c && where.conversation.OR.some((clause) => matchRow(clause, c)) ? m : null;
      },
    },
  };
  return {
    db: { prisma, users, members, channels, messages, conversations, directMessages, reports: safety.reports, blocks: safety.blocks },
    session: { userId: null as string | null },
  };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => {
    const found = db.users.find((u) => u.id === session.userId);
    return { user: found ?? null, refusal: null };
  },
}));

import { GET as READ, POST as FILE } from "@/app/api/reports/route";
import { PATCH as HANDLE } from "@/app/api/reports/[id]/route";
import { loadQueue, markHandled, openReportCount } from "@/lib/reports";
import { mayReadReport, REPORT_NOTE_MAX, REPORTS_PER_DAY } from "@/lib/moderation";
import { isSiteOwner } from "@/lib/site-owner";

const url = "http://localhost/api/reports";
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function file(userId: string | null, body: unknown) {
  session.userId = userId;
  const res = await FILE(new NextRequest(url, json(body)));
  return { status: res.status, body: await res.json() };
}
async function handle(userId: string, reportId: string) {
  session.userId = userId;
  const res = await HANDLE(new NextRequest(`${url}/${reportId}`, { method: "PATCH" }), ctx(reportId));
  return { status: res.status, body: await res.json() };
}
async function read(userId: string | null, query = "") {
  session.userId = userId;
  const res = await READ(new NextRequest(`${url}${query}`));
  return { status: res.status, body: await res.json() };
}
const reportOf = (messageId: string, extra: Record<string, unknown> = {}) => ({ kind: "message", messageId, reason: "HARASSMENT", ...extra });

// The site's owner is named by Clerk user id (SITE_OWNER_CLERK_IDS), never by an address
const SITE_OWNER = "user_sam";

beforeEach(() => {
  vi.stubEnv("SITE_OWNER_CLERK_IDS", ` ${SITE_OWNER} , user_other`);
  for (const rows of [db.users, db.members, db.channels, db.messages, db.conversations, db.directMessages, db.reports, db.blocks]) rows.length = 0;
  for (const [id, name] of [["olga", "Olga"], ["mo", "Mo"], ["gus", "Gus"], ["bad", "Bad"], ["gina", "Gina"], ["sam", "Sam"], ["zed", "Zed"]]) {
    db.users.push({ id, name, email: `${id}@example.test`, clerkId: `user_${id}` });
  }
  // Server s1: Olga owns it, Mo moderates, Gus, Bad and Gina are guests. Server s2 is Zed's own.
  const join = (userId: string, serverId: string, role: MemberRole) => db.members.push({ id: `m-${userId}-${serverId}`, userId, serverId, role });
  join("olga", "s1", MemberRole.OWNER);
  join("mo", "s1", MemberRole.MODERATOR);
  join("gus", "s1", MemberRole.GUEST);
  join("bad", "s1", MemberRole.GUEST);
  join("gina", "s1", MemberRole.GUEST);
  join("zed", "s2", MemberRole.OWNER);
  db.channels.push({ id: "c1", serverId: "s1", isPrivate: false }, { id: "c2", serverId: "s2", isPrivate: false });
  db.messages.push(
    { id: "m-bad", content: "an unkind **message**", serverId: "s1", channelId: "c1", authorId: "bad" },
    { id: "m-mo", content: "a moderator's message", serverId: "s1", channelId: "c1", authorId: "mo" },
    { id: "m-gus", content: "Gus's own message", serverId: "s1", channelId: "c1", authorId: "gus" },
    { id: "m-zed", content: "Zed's message", serverId: "s2", channelId: "c2", authorId: "zed" },
  );
  db.conversations.push({ id: "conv-1", userOneId: "bad", userTwoId: "gus" });
  db.directMessages.push({ id: "dm-bad", content: "a private threat", authorId: "bad", conversationId: "conv-1" });
});

describe("filing a report", () => {
  it("files a report of a channel message into the queue of its server, with the text as it stood", async () => {
    const res = await file("gus", reportOf("m-bad", { note: "  it keeps happening  " }));
    expect(res.status).toBe(201);
    // The answer holds the id and nothing about the queue or the person
    expect(Object.keys(res.body)).toEqual(["report"]);
    expect(Object.keys(res.body.report)).toEqual(["id"]);
    expect(db.reports).toHaveLength(1);
    expect(db.reports[0]).toMatchObject({
      reporterId: "gus",
      serverId: "s1",
      targetUserId: "bad",
      targetMessageId: "m-bad",
      targetDirectMessageId: null,
      targetText: "an unkind **message**",
      reason: "HARASSMENT",
      note: "it keeps happening",
      handledAt: null,
    });
  });

  it("names the author of a message whose author has since been kicked", async () => {
    db.members.splice(db.members.findIndex((m) => m.userId === "bad"), 1);
    expect((await file("gus", reportOf("m-bad"))).status).toBe(201);
    expect(db.reports[0]).toMatchObject({ serverId: "s1", targetUserId: "bad", targetMessageId: "m-bad" });
    const [shown] = await loadQueue({ serverId: "s1" }, "olga", false);
    expect(shown.target).toMatchObject({ id: "bad", name: "Bad" });
  });

  it("files a report of a direct message with no server, so no server's moderators can reach it", async () => {
    const res = await file("gus", { kind: "directMessage", messageId: "dm-bad", reason: "THREATS" });
    expect(res.status).toBe(201);
    expect(db.reports[0]).toMatchObject({ serverId: null, targetUserId: "bad", targetDirectMessageId: "dm-bad", targetMessageId: null });
  });

  it("files a report of a person from a server's member list, to that server", async () => {
    const res = await file("gus", { kind: "user", userId: "bad", serverId: "s1", reason: "SPAM" });
    expect(res.status).toBe(201);
    expect(db.reports[0]).toMatchObject({ serverId: "s1", targetUserId: "bad", targetMessageId: null, targetText: null });
  });

  it("files a report of a person met in a conversation, outside any server, for the site's owner", async () => {
    const res = await file("gus", { kind: "user", userId: "bad", reason: "OTHER" });
    expect(res.status).toBe(201);
    expect(db.reports[0]).toMatchObject({ serverId: null, targetUserId: "bad" });
  });

  it("answers the same report twice with the first one, while it is open", async () => {
    const first = await file("gus", reportOf("m-bad"));
    const again = await file("gus", reportOf("m-bad", { reason: "SPAM" }));
    expect(again.status).toBe(200);
    expect(again.body.report.id).toBe(first.body.report.id);
    expect(db.reports).toHaveLength(1);
    // Another person's report of the same message is their own
    expect((await file("gina", reportOf("m-bad"))).status).toBe(201);
  });

  it("refuses what the reporter cannot see: 404, one answer for every case", async () => {
    const answers = [
      await file("gus", reportOf("m-zed")), // a message of a server they are not in
      await file("gus", reportOf("nothing")), // a message that does not exist
      await file("gina", { kind: "directMessage", messageId: "dm-bad", reason: "SPAM" }), // a conversation of two others
      await file("gus", { kind: "user", userId: "zed", serverId: "s1", reason: "SPAM" }), // a person who is not in that server
      await file("gina", { kind: "user", userId: "bad", reason: "SPAM" }), // no conversation, no server named
    ];
    for (const answer of answers) expect(answer).toEqual({ status: 404, body: { error: "Nothing to report was found" } });
    expect(db.reports).toHaveLength(0);
  });

  it("refuses a report of a message in a private channel the reporter is not on", async () => {
    db.channels[0].isPrivate = true;
    expect((await file("gus", reportOf("m-bad"))).status).toBe(404);
    // The owner and the moderators read every channel, so they may report there
    expect((await file("mo", reportOf("m-bad"))).status).toBe(201);
  });

  it("refuses a report of oneself or of one's own message: 400", async () => {
    expect((await file("gus", reportOf("m-gus"))).status).toBe(400);
    expect((await file("gus", { kind: "user", userId: "gus", serverId: "s1", reason: "SPAM" })).status).toBe(400);
    expect((await file("bad", { kind: "directMessage", messageId: "dm-bad", reason: "SPAM" })).status).toBe(400);
    expect(db.reports).toHaveLength(0);
  });

  it("takes only a reason from the list and a line of at most 300 characters", async () => {
    expect((await file("gus", reportOf("m-bad", { reason: "BORING" }))).status).toBe(400);
    expect((await file("gus", reportOf("m-bad", { reason: undefined }))).status).toBe(400);
    expect((await file("gus", reportOf("m-bad", { note: "x".repeat(REPORT_NOTE_MAX + 1) }))).status).toBe(400);
    expect((await file("gus", reportOf("m-bad", { note: "x".repeat(REPORT_NOTE_MAX) }))).status).toBe(201);
    expect((await file("gus", { kind: "other", messageId: "m-bad", reason: "SPAM" })).status).toBe(400);
  });

  it("cleans the line: control characters and direction marks become spaces, and an empty line is none", async () => {
    await file("gus", reportOf("m-bad", { note: "bad‮text\nhere" }));
    expect(db.reports[0].note).toBe("bad text here");
    db.reports.length = 0;
    await file("gus", reportOf("m-bad", { note: "   " }));
    expect(db.reports[0].note).toBeNull();
  });

  it("needs a signed-in person", async () => {
    expect((await file(null, reportOf("m-bad"))).status).toBe(401);
  });

  it("stops a person at 20 reports in a day", async () => {
    for (let i = 0; i < REPORTS_PER_DAY; i++) {
      db.messages.push({ id: `extra-${i}`, content: `message ${i}`, serverId: "s1", channelId: "c1", authorId: "bad" });
      expect((await file("gus", reportOf(`extra-${i}`))).status).toBe(201);
    }
    const res = await file("gus", reportOf("m-bad"));
    expect(res.status).toBe(429);
    expect(db.reports).toHaveLength(REPORTS_PER_DAY);
  });
});

describe("who reads a report and who closes it", () => {
  /** A report of Bad's message in s1, a report of Mo's message in s1, and a report of Bad's direct message. */
  async function fileThree() {
    const inServer = (await file("gus", reportOf("m-bad"))).body.report.id as string;
    const aboutMod = (await file("gus", reportOf("m-mo"))).body.report.id as string;
    const direct = (await file("gus", { kind: "directMessage", messageId: "dm-bad", reason: "THREATS" })).body.report.id as string;
    return { inServer, aboutMod, direct };
  }

  it("shows a report of a server to its owner and its moderators, and to nobody else", async () => {
    const { inServer } = await fileThree();
    const ids = async (viewer: string) => (await loadQueue({ serverId: "s1" }, viewer, false)).map((r) => r.id);
    expect(await ids("olga")).toContain(inServer);
    expect(await ids("mo")).toContain(inServer);

    // The closing route is the gate for everyone else
    for (const other of ["gus", "gina", "zed", "sam"]) expect((await handle(other, inServer)).status).toBe(404);
    expect(db.reports.find((r) => r.id === inServer)!.handledAt).toBeNull();
    expect((await handle("mo", inServer)).status).toBe(200);
  });

  it("never shows a report to the person it is about, even when they are a moderator or the owner", async () => {
    const { inServer, aboutMod } = await fileThree();
    // Mo is reported: Olga reads that report, Mo does not, though Mo reads the one about Bad
    const queueOf = async (viewer: string) => (await loadQueue({ serverId: "s1" }, viewer, false)).map((r) => r.id);
    expect(await queueOf("olga")).toEqual(expect.arrayContaining([inServer, aboutMod]));
    expect(await queueOf("mo")).toEqual([inServer]);
    expect((await handle("mo", aboutMod)).status).toBe(404);
    expect(await openReportCount({ serverId: "s1" }, "mo")).toBe(1);
    expect(await openReportCount({ serverId: "s1" }, "olga")).toBe(2);

    // The reported owner is not shown a report about them either
    await file("gus", { kind: "user", userId: "olga", serverId: "s1", reason: "OTHER" });
    const about = db.reports.find((r) => r.targetUserId === "olga")!;
    expect(await queueOf("olga")).not.toContain(about.id);
    expect((await handle("olga", about.id as string)).status).toBe(404);
    expect((await handle("mo", about.id as string)).status).toBe(200);
  });

  it("gives a report of a direct message to the site's owner only", async () => {
    const { direct } = await fileThree();
    // No owner or moderator of the reporter's server reads it, nor the reporter, nor the reported person
    for (const other of ["olga", "mo", "gus", "bad", "gina", "zed"]) expect((await handle(other, direct)).status).toBe(404);
    expect(db.reports.find((r) => r.id === direct)!.handledAt).toBeNull();
    // The site's owner does, matched by address without regard to case or the spaces around it
    const siteQueue = await loadQueue({ serverId: null }, "sam", false);
    expect(siteQueue.map((r) => r.id)).toEqual([direct]);
    expect(siteQueue[0]).toMatchObject({ text: "a private threat", kind: "message" });
    expect((await handle("sam", direct)).status).toBe(200);
  });

  it("keeps a report of a direct message out of every server's queue", async () => {
    await fileThree();
    for (const viewer of ["olga", "mo"]) {
      for (const serverId of ["s1", "s2"]) {
        const texts = (await loadQueue({ serverId }, viewer, false)).map((r) => r.text);
        expect(texts).not.toContain("a private threat");
      }
    }
  });

  it("lets nobody read a report outside a server when the site has no owner set", async () => {
    vi.stubEnv("SITE_OWNER_CLERK_IDS", "");
    const { direct } = await fileThree();
    for (const other of ["sam", "olga", "mo"]) expect((await handle(other, direct)).status).toBe(404);
  });

  it("marks a report handled once: the first time and the first person stay", async () => {
    const { inServer } = await fileThree();
    const first = await handle("olga", inServer);
    expect(first.status).toBe(200);
    const stored = db.reports.find((r) => r.id === inServer)!;
    expect(stored.handledById).toBe("olga");
    const at = stored.handledAt;
    const second = await handle("mo", inServer);
    expect(second.status).toBe(200);
    expect(stored.handledById).toBe("olga");
    expect(stored.handledAt).toEqual(at);
    expect(second.body.report.handledAt).toBe((at as Date).toISOString());
    // It moves from the open list to the handled one
    expect((await loadQueue({ serverId: "s1" }, "olga", false)).map((r) => r.id)).not.toContain(inServer);
    expect((await loadQueue({ serverId: "s1" }, "olga", true)).map((r) => r.id)).toEqual([inServer]);
  });

  it("answers 404 for a report that does not exist, for the same people who are refused a real one", async () => {
    const { inServer } = await fileThree();
    const missing = await handle("gus", "no-such-report");
    const refused = await handle("gus", inServer);
    expect(refused).toEqual(missing);
  });

  it("puts no email address in the queue, and names the reporter only to those who read it", async () => {
    await fileThree();
    const rows = await loadQueue({ serverId: "s1" }, "olga", false);
    expect(JSON.stringify(rows)).not.toContain("example.test");
    expect(rows[0].reporter).toBe("Gus");
    expect(rows[0].target).toEqual({ id: "bad", name: "Bad", avatarId: null });
  });

  it("reads a report whose message was deleted since, from the text kept with it", async () => {
    const { inServer } = await fileThree();
    const row = db.reports.find((r) => r.id === inServer)!;
    row.targetMessageId = null; // ON DELETE SET NULL
    const [shown] = (await loadQueue({ serverId: "s1" }, "olga", false)).filter((r) => r.id === inServer);
    expect(shown).toMatchObject({ kind: "message", messageGone: true, text: "an unkind **message**" });
  });
});

describe("reading a queue through GET /api/reports", () => {
  async function fileThree() {
    const inServer = (await file("gus", reportOf("m-bad"))).body.report.id as string;
    const aboutMod = (await file("gus", reportOf("m-mo"))).body.report.id as string;
    const direct = (await file("gus", { kind: "directMessage", messageId: "dm-bad", reason: "THREATS" })).body.report.id as string;
    return { inServer, aboutMod, direct };
  }
  const ids = (body: { reports: { id: string }[] }) => body.reports.map((r) => r.id);

  it("hands a server's queue to its owner and its moderators", async () => {
    const { inServer, aboutMod } = await fileThree();
    const owner = await read("olga", "?serverId=s1");
    expect(owner.status).toBe(200);
    expect(ids(owner.body).sort()).toEqual([inServer, aboutMod].sort());
    // The moderator reads the same queue less the report about themselves
    expect(ids((await read("mo", "?serverId=s1")).body)).toEqual([inServer]);
  });

  it("answers 404 to a guest, a stranger, another server's owner and the site's owner, and loads no report for them", async () => {
    await fileThree();
    const loaded = vi.spyOn(db.prisma.report, "findMany");
    const answers = [];
    for (const other of ["gus", "gina", "bad", "zed", "sam"]) answers.push(await read(other, "?serverId=s1"));
    for (const answer of answers) expect(answer).toEqual({ status: 404, body: { error: "Reports not found" } });
    expect(loaded).not.toHaveBeenCalled();
    loaded.mockRestore();
  });

  it("answers a server that does not exist exactly as it answers a server the reader may not read", async () => {
    await fileThree();
    expect(await read("gus", "?serverId=nowhere")).toEqual(await read("gus", "?serverId=s1"));
  });

  it("hands the site's own queue, the direct messages, to the site's owner alone", async () => {
    const { direct } = await fileThree();
    const site = await read("sam");
    expect(site.status).toBe(200);
    expect(ids(site.body)).toEqual([direct]);
    expect(site.body.reports[0]).toMatchObject({ text: "a private threat", kind: "message", reporter: "Gus" });
    // Not the owner of the server the reporter is in, not a moderator, not the reporter, not the reported person
    for (const other of ["olga", "mo", "gus", "bad", "gina", "zed"]) expect((await read(other)).status).toBe(404);
    // Running the site opens no server's queue
    expect((await read("sam", "?serverId=s1")).status).toBe(404);
  });

  it("never lists the reported person's own report, even to the site's owner or to a server's owner", async () => {
    // Sam and Gus meet in a conversation outside any server, so a report of Sam goes to the site's own queue
    db.conversations.push({ id: "conv-2", userOneId: "gus", userTwoId: "sam" });
    expect((await file("gus", { kind: "user", userId: "sam", reason: "OTHER" })).status).toBe(201);
    const about = db.reports.find((r) => r.targetUserId === "sam")!;
    expect(about.serverId).toBeNull();
    expect(ids((await read("sam")).body)).not.toContain(about.id);
    expect((await handle("sam", about.id as string)).status).toBe(404);
    // Another site owner reads it
    vi.stubEnv("SITE_OWNER_CLERK_IDS", `${SITE_OWNER},user_other`);
    db.users.push({ id: "other", name: "Other", email: "other@example.test", clerkId: "user_other" });
    expect(ids((await read("other")).body)).toContain(about.id);
  });

  it("lists the handled reports, newest first, with show=handled, and takes a handled report out of the open list", async () => {
    const { inServer, aboutMod } = await fileThree();
    await handle("olga", inServer);
    await handle("olga", aboutMod);
    const loaded = vi.spyOn(db.prisma.report, "findMany");
    expect(await read("olga", "?serverId=s1")).toMatchObject({ status: 200, body: { reports: [] } });
    const done = await read("olga", "?serverId=s1&show=handled");
    expect(ids(done.body).sort()).toEqual([aboutMod, inServer].sort());
    expect(done.body.reports[0].handledBy).toBe("Olga");
    // The queries ask for the order: the open ones oldest first, the handled ones newest first (the in-memory database does not sort)
    expect(loaded.mock.calls[0][0]).toMatchObject({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], where: { handledAt: null } });
    expect(loaded.mock.calls[1][0]).toMatchObject({ orderBy: [{ handledAt: "desc" }, { id: "desc" }], where: { handledAt: { not: null } } });
    loaded.mockRestore();
  });

  it("puts no email address in the answer", async () => {
    await fileThree();
    expect(JSON.stringify((await read("olga", "?serverId=s1")).body)).not.toContain("example.test");
    expect(JSON.stringify((await read("sam")).body)).not.toContain("example.test");
  });

  it("needs a signed-in person, and an id that can be stored", async () => {
    expect((await read(null)).status).toBe(401);
    expect((await read("olga", "?serverId=")).status).toBe(400);
    expect((await read("olga", `?serverId=${"x".repeat(101)}`)).status).toBe(400);
    expect((await read("olga", "?serverId=%00")).status).toBe(400);
  });

  it("closes a report once even when two readers press at once: the first time and person stay", async () => {
    const { inServer } = await fileThree();
    const first = new Date("2026-12-15T16:00:00Z");
    const second = new Date("2026-12-15T16:00:05Z");
    const [a, b] = await Promise.all([markHandled(inServer, "olga", false, first), markHandled(inServer, "mo", false, second)]);
    const stored = db.reports.find((r) => r.id === inServer)!;
    expect(stored.handledById).toBe("olga");
    expect(stored.handledAt).toEqual(first);
    expect(a!.handledAt).toBe(first.toISOString());
    expect(b!.handledAt).toBe(first.toISOString());
  });
});

describe("the rule itself", () => {
  const scope = (serverId: string | null, targetUserId: string | null) => ({ serverId, targetUserId });
  const reader = (role: MemberRole | null, over: Partial<{ userId: string; isSiteOwner: boolean }> = {}) => ({
    userId: "me",
    role,
    isSiteOwner: false,
    ...over,
  });

  it("reads a server's report by role: the owner and the moderators, never a guest or a stranger", () => {
    expect(mayReadReport(scope("s1", "x"), reader(MemberRole.OWNER))).toBe(true);
    expect(mayReadReport(scope("s1", "x"), reader(MemberRole.MODERATOR))).toBe(true);
    expect(mayReadReport(scope("s1", "x"), reader(MemberRole.GUEST))).toBe(false);
    expect(mayReadReport(scope("s1", "x"), reader(null))).toBe(false);
    // Running the site gives no reading of a server's reports
    expect(mayReadReport(scope("s1", "x"), reader(null, { isSiteOwner: true }))).toBe(false);
  });

  it("reads a report outside a server only as the site's owner, whatever the role elsewhere", () => {
    expect(mayReadReport(scope(null, "x"), reader(null, { isSiteOwner: true }))).toBe(true);
    expect(mayReadReport(scope(null, "x"), reader(MemberRole.OWNER))).toBe(false);
    expect(mayReadReport(scope(null, "x"), reader(MemberRole.MODERATOR))).toBe(false);
  });

  it("refuses the reported person in every role, including the site's owner", () => {
    for (const role of [MemberRole.OWNER, MemberRole.MODERATOR, MemberRole.GUEST, null]) {
      expect(mayReadReport(scope("s1", "me"), reader(role))).toBe(false);
    }
    expect(mayReadReport(scope(null, "me"), reader(null, { isSiteOwner: true }))).toBe(false);
  });

  it("reads the list of site owners from the environment, by Clerk user id", () => {
    const sam = { clerkId: "user_sam" };
    expect(isSiteOwner(sam, " user_sam , user_b")).toBe(true);
    expect(isSiteOwner({ clerkId: "user_b" }, "user_sam,user_b")).toBe(true);
    expect(isSiteOwner({ clerkId: "user_x" }, "user_sam")).toBe(false);
    expect(isSiteOwner({ clerkId: "USER_SAM" }, "user_sam")).toBe(false); // an id is exact
    vi.stubEnv("SITE_OWNER_CLERK_IDS", "");
    expect(isSiteOwner(sam)).toBe(false); // the environment names nobody
    vi.stubEnv("SITE_OWNER_CLERK_IDS", "user_sam");
    expect(isSiteOwner(sam)).toBe(true); // and the environment is what is read when none is passed
    expect(isSiteOwner(sam, "")).toBe(false);
    expect(isSiteOwner(null, "user_sam")).toBe(false);
    expect(isSiteOwner({ clerkId: "" }, ",")).toBe(false);
  });

  it("does not take an email address for the site's owner, and never an orphaned account", () => {
    // The old variable names nobody, and an id in the list is not met by an address that looks like one
    vi.stubEnv("SITE_OWNER_EMAILS", "sam@example.test");
    vi.stubEnv("SITE_OWNER_CLERK_IDS", "");
    expect(isSiteOwner({ clerkId: "user_new", email: "sam@example.test" } as never)).toBe(false);
    // A recycled address is a new Clerk user: it has another id, so it is not the owner the old one was
    expect(isSiteOwner({ clerkId: "user_new" }, "user_sam")).toBe(false);
    // The row of the owner's gone Clerk user is flagged orphaned and is nobody's
    expect(isSiteOwner({ clerkId: "user_sam", orphanedAt: new Date() }, "user_sam")).toBe(false);
  });

});
