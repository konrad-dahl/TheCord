// @vitest-environment node
// Reports through the real routes over an in-memory database: filing a report of a person, where each one lands
// (a report of a message carries its evidence: e2ee-report-evidence.test.ts), and who can read or close it. The matrix at the end is the one the card asks to prove: a report is
// visible only to those allowed to see it (the owner and the moderators of its server, the site's owner for a report outside
// any server), and never to the reported person, whatever their role.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSafetyTables, matchRow } = await import("./fake-safety-db");
  const { createRateCounters, withRateCounters } = await import("./fake-rate-counters");
  const safety = createFakeSafetyTables();
  type Row = Record<string, unknown>;
  const users: { id: string; name: string; email: string; sealedEmail: string; emailHash: string; clerkId: string; orphanedAt?: Date | null }[] = [];
  const members: { id: string; userId: string; serverId: string; role: string }[] = [];
  const conversations: { id: string; userOneId: string; userTwoId: string }[] = [];
  const user = (id: unknown) => users.find((u) => u.id === id) ?? null;
  const counters = createRateCounters();
  const ownerOf = (serverId: unknown) => members.find((m) => m.serverId === serverId && m.role === "OWNER")?.userId ?? null;

  const prisma = withRateCounters({
    ...safety.models,
    server: { findUnique: async ({ where }: { where: { id: string } }) => ({ ownerId: ownerOf(where.id) }) },
    user: {
      findMany: async ({ where }: { where: { clerkId: { in: string[] } } }) => users.filter((u) => where.clerkId.in.includes(u.clerkId) && !u.orphanedAt),
    },
    /** The one raw query of the queue: the ids of the reports about the owner of their server. */
    $queryRaw: async (_strings: TemplateStringsArray, viewerId: unknown, handled: unknown) =>
      safety.reports.filter((r) => r.serverId && r.targetUserId && r.targetUserId === ownerOf(r.serverId) && r.targetUserId !== viewerId && (r.handledAt !== null) === handled).map((r) => ({ id: r.id })),
    report: {
      ...safety.models.report,
      findUnique: async (args: { where: { id: string } }) => {
        const row = await safety.models.report.findUnique(args);
        return row && { ...row, server: row.serverId ? { ownerId: ownerOf(row.serverId) } : null };
      },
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
    conversation: {
      findFirst: async ({ where }: { where: Row }) => conversations.find((c) => matchRow(where, c)) ?? null,
    },
  }, counters);
  return {
    db: { prisma, users, members, conversations, reports: safety.reports, blocks: safety.blocks, counters },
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

import { sealedColumns } from "@/lib/address";
import { GET as READ, POST as FILE } from "@/app/api/reports/route";
import { PATCH as HANDLE } from "@/app/api/reports/[id]/route";
import { loadQueue, markHandled, openReportCount } from "@/lib/reports";
import { mayReadReport, REPORT_NOTE_MAX, REPORTS_PER_DAY } from "@/lib/moderation";
import { isSiteOwner } from "@/lib/site-owner";
import { setMailClient, type MailMessage } from "@/lib/mail";
import { REPORT_MAIL_RATE, resetReportMail, settleReportMail } from "@/lib/report-mail";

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
/** A report of a member of s1. */
const reportOf = (userId: string, extra: Record<string, unknown> = {}) => ({ kind: "user", userId, serverId: "s1", reason: "HARASSMENT", ...extra });
/** A report of a person met in a conversation, outside any server. */
const reportOutside = (userId: string, extra: Record<string, unknown> = {}) => ({ kind: "user", userId, reason: "THREATS", ...extra });

// The site's owner is named by Clerk user id (SITE_OWNER_CLERK_IDS), never by an address
const SITE_OWNER = "user_sam";

beforeEach(() => {
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("SITE_OWNER_CLERK_IDS", ` ${SITE_OWNER} , user_other`);
  for (const rows of [db.users, db.members, db.conversations, db.reports, db.blocks]) rows.length = 0;
  for (const [id, name] of [["olga", "Olga"], ["mo", "Mo"], ["gus", "Gus"], ["bad", "Bad"], ["gina", "Gina"], ["sam", "Sam"], ["zed", "Zed"]]) {
    db.users.push({ id, name, email: `${id}@example.test`, ...sealedColumns(id, `${id}@example.test`), clerkId: `user_${id}` });
  }
  // Server s1: Olga owns it, Mo moderates, Gus, Bad and Gina are guests. Server s2 is Zed's own.
  const join = (userId: string, serverId: string, role: MemberRole) => db.members.push({ id: `m-${userId}-${serverId}`, userId, serverId, role });
  join("olga", "s1", MemberRole.OWNER);
  join("mo", "s1", MemberRole.MODERATOR);
  join("gus", "s1", MemberRole.GUEST);
  join("bad", "s1", MemberRole.GUEST);
  join("gina", "s1", MemberRole.GUEST);
  join("zed", "s2", MemberRole.OWNER);
  db.conversations.push({ id: "conv-1", userOneId: "bad", userTwoId: "gus" });
});

describe("filing a report", () => {
  it("files a report of a person from a server's member list, to that server", async () => {
    const res = await file("gus", reportOf("bad", { note: "  it keeps happening  " }));
    expect(res.status).toBe(201);
    // The answer holds the id and nothing about the queue or the person
    expect(res.body).toEqual({ report: { id: expect.any(String) } });
    expect(db.reports).toHaveLength(1);
    expect(db.reports[0]).toMatchObject({ reporterId: "gus", serverId: "s1", targetUserId: "bad", reason: "HARASSMENT", note: "it keeps happening", handledAt: null });
  });

  it("files a report of a person met in a conversation, outside any server, for the site's owner", async () => {
    const res = await file("gus", { kind: "user", userId: "bad", reason: "OTHER" });
    expect(res.status).toBe(201);
    expect(db.reports[0]).toMatchObject({ serverId: null, targetUserId: "bad" });
  });

  it("answers the same report twice with the first one, while it is open", async () => {
    const first = await file("gus", reportOf("bad"));
    const again = await file("gus", reportOf("bad", { reason: "SPAM" }));
    expect(again.status).toBe(200);
    expect(again.body.report.id).toBe(first.body.report.id);
    expect(db.reports).toHaveLength(1);
    // Another person's report of the same person is their own
    expect((await file("gina", reportOf("bad"))).status).toBe(201);
  });

  it("refuses what the reporter cannot see: 404, one answer for every case", async () => {
    const answers = [
      await file("gus", reportOf("nobody")), // a person who does not exist
      await file("zed", reportOf("bad")), // a server the reporter is not in
      await file("gus", { kind: "user", userId: "zed", serverId: "s1", reason: "SPAM" }), // a person who is not in that server
      await file("gina", { kind: "user", userId: "bad", reason: "SPAM" }), // no conversation, no server named
    ];
    for (const answer of answers) expect(answer).toEqual({ status: 404, body: { error: "Nothing to report was found" } });
    expect(db.reports).toHaveLength(0);
  });

  it("refuses a report of oneself: 400", async () => {
    expect((await file("gus", { kind: "user", userId: "gus", serverId: "s1", reason: "SPAM" })).status).toBe(400);
    expect(db.reports).toHaveLength(0);
  });

  it("takes no report that names a stored message, which an older page still sends: 400, and nothing is written", async () => {
    for (const kind of ["message", "directMessage"]) expect((await file("gus", { kind, messageId: "m1", reason: "SPAM" })).status).toBe(400);
    expect(db.reports).toHaveLength(0);
  });

  it("takes only a reason from the list and a line of at most 300 characters", async () => {
    expect((await file("gus", reportOf("bad", { reason: "BORING" }))).status).toBe(400);
    expect((await file("gus", reportOf("bad", { reason: undefined }))).status).toBe(400);
    expect((await file("gus", reportOf("bad", { note: "x".repeat(REPORT_NOTE_MAX + 1) }))).status).toBe(400);
    expect((await file("gus", reportOf("bad", { note: "x".repeat(REPORT_NOTE_MAX) }))).status).toBe(201);
    expect((await file("gus", { kind: "other", userId: "bad", reason: "SPAM" })).status).toBe(400);
  });

  it("cleans the line: control characters and direction marks become spaces, and an empty line is none", async () => {
    await file("gus", reportOf("bad", { note: "bad‮text\nhere" }));
    expect(db.reports[0].note).toBe("bad text here");
    db.reports.length = 0;
    await file("gus", reportOf("bad", { note: "   " }));
    expect(db.reports[0].note).toBeNull();
  });

  it("needs a signed-in person", async () => {
    expect((await file(null, reportOf("bad"))).status).toBe(401);
  });

  it("stops a person at 20 reports in a day", async () => {
    for (let i = 0; i < REPORTS_PER_DAY; i++) {
      db.members.push({ id: `m-extra-${i}`, userId: `extra-${i}`, serverId: "s1", role: MemberRole.GUEST });
      expect((await file("gus", reportOf(`extra-${i}`))).status).toBe(201);
    }
    const res = await file("gus", reportOf("bad"));
    expect(res.status).toBe(429);
    expect(db.reports).toHaveLength(REPORTS_PER_DAY);
  });
});

describe("who reads a report and who closes it", () => {
  /** A report of Bad in s1, a report of Mo in s1, and a report of Bad from a conversation. */
  async function fileThree() {
    const inServer = (await file("gus", reportOf("bad"))).body.report.id as string;
    const aboutMod = (await file("gus", reportOf("mo"))).body.report.id as string;
    const direct = (await file("gus", reportOutside("bad"))).body.report.id as string;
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

  it("gives a report from outside any server to the site's owner only", async () => {
    const { direct } = await fileThree();
    // No owner or moderator of the reporter's server reads it, nor the reporter, nor the reported person
    for (const other of ["olga", "mo", "gus", "bad", "gina", "zed"]) expect((await handle(other, direct)).status).toBe(404);
    expect(db.reports.find((r) => r.id === direct)!.handledAt).toBeNull();
    // The site's owner does, matched by address without regard to case or the spaces around it
    const siteQueue = await loadQueue({ serverId: null }, "sam", false);
    expect(siteQueue.map((r) => r.id)).toEqual([direct]);
    expect(siteQueue[0]).toMatchObject({ text: null, kind: "user" });
    expect((await handle("sam", direct)).status).toBe(200);
  });

  it("keeps a report from outside any server out of every server's queue", async () => {
    const { direct } = await fileThree();
    for (const viewer of ["olga", "mo"]) for (const serverId of ["s1", "s2"]) expect((await loadQueue({ serverId }, viewer, false)).map((r) => r.id)).not.toContain(direct);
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
});

describe("a report about the owner of a server", () => {
  const sent: MailMessage[] = [];
  beforeEach(() => {
    sent.length = 0;
    db.counters.rows.length = 0;
    setMailClient({ send: async (message) => void sent.push(message) });
  });
  afterEach(() => {
    setMailClient();
    resetReportMail();
    vi.useRealTimers();
  });
  const aboutOwner = async (from = "gus") => (await file(from, reportOf("olga", { note: "she will not stop" }))).body.report.id as string;
  const siteIds = async (query = "") => ((await read("sam", query)).body.reports as { id: string }[]).map((r) => r.id);

  it("is read and closed by the site's owner, who sees what the report holds and still nothing of the server", async () => {
    const id = await aboutOwner();
    const ordinary = (await file("gus", reportOf("bad"))).body.report.id as string;
    const { status, body } = await read("sam");
    expect(status).toBe(200);
    expect(body.reports.map((r: { id: string }) => r.id)).toEqual([id]);
    expect(body.reports[0]).toMatchObject({ kind: "user", note: "she will not stop", reporter: "Gus", target: { id: "olga" }, ownerOfServerId: "s1" });
    // Not the server's queue, and not a report about anybody else in it
    expect((await read("sam", "?serverId=s1")).status).toBe(404);
    expect((await handle("sam", ordinary)).status).toBe(404);

    expect((await handle("sam", id)).status).toBe(200);
    expect(await siteIds()).toEqual([]);
    expect(await siteIds("?show=handled")).toEqual([id]);
  });

  it("is never seen by the owner it is about, and is a moderator's to read as before", async () => {
    const id = await aboutOwner();
    expect((await read("olga", "?serverId=s1")).body.reports).toEqual([]);
    expect((await read("olga")).status).toBe(404);
    expect((await handle("olga", id)).status).toBe(404);
    expect((await read("mo", "?serverId=s1")).body.reports.map((r: { id: string }) => r.id)).toEqual([id]);
    for (const other of ["gus", "gina", "zed"]) expect((await handle(other, id)).status).toBe(404);
  });

  it("is not shown to the site's owner, nor told to them, when they own that server themselves", async () => {
    db.members.find((m) => m.serverId === "s1" && m.role === "OWNER")!.userId = "sam";
    const id = (await file("gus", reportOf("sam"))).body.report.id as string;
    await settleReportMail();
    expect(await siteIds()).toEqual([]);
    expect((await handle("sam", id)).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("is told to the site's owner in a mail that holds nothing of it", async () => {
    await aboutOwner();
    await settleReportMail();
    expect(sent.map((m) => m.to)).toEqual(["sam@example.test"]);
    const whole = JSON.stringify(sent[0]);
    expect(whole).toContain("/en/reports");
    expect(whole).toContain("/rapporter");
    for (const word of ["Olga", "Gus", "s1", "HARASSMENT", "she will not stop", "olga"]) expect(whole).not.toContain(word);
    expect(whole).not.toMatch(/href|https?:/);
  });

  it("sends a mail for a report outside servers too, and none for a report the server's own people read", async () => {
    await file("gus", reportOf("bad"));
    await settleReportMail();
    expect(sent).toHaveLength(0);
    await file("gus", reportOutside("bad"));
    await settleReportMail();
    expect(sent).toHaveLength(1);
  });

  it("sends one an hour, and then tells of what came meanwhile only if it still waits", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await aboutOwner("gus");
    await settleReportMail();
    const second = await aboutOwner("gina");
    await aboutOwner("bad");
    await settleReportMail();
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(REPORT_MAIL_RATE.windowMs + 2000);
    await settleReportMail();
    expect(sent).toHaveLength(2);

    await file("mo", reportOf("olga"));
    await settleReportMail();
    for (const row of db.reports) row.handledAt = new Date();
    await vi.advanceTimersByTimeAsync(REPORT_MAIL_RATE.windowMs + 2000);
    await settleReportMail();
    expect(sent).toHaveLength(2);
    expect(second).toBeTruthy();
  });
});

describe("reading a queue through GET /api/reports", () => {
  async function fileThree() {
    const inServer = (await file("gus", reportOf("bad"))).body.report.id as string;
    const aboutMod = (await file("gus", reportOf("mo"))).body.report.id as string;
    const direct = (await file("gus", reportOutside("bad"))).body.report.id as string;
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

  it("hands the site's own queue to the site's owner alone", async () => {
    const { direct } = await fileThree();
    const site = await read("sam");
    expect(site.status).toBe(200);
    expect(ids(site.body)).toEqual([direct]);
    expect(site.body.reports[0]).toMatchObject({ text: null, kind: "user", reporter: "Gus" });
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
    db.users.push({ id: "other", name: "Other", email: "other@example.test", ...sealedColumns("other", "other@example.test"), clerkId: "user_other" });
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
    // Unless it is about the server's owner, whom nobody there may be left to read it
    expect(mayReadReport({ ...scope("s1", "x"), ownerId: "x" }, reader(null, { isSiteOwner: true }))).toBe(true);
    expect(mayReadReport({ ...scope("s1", "x"), ownerId: "y" }, reader(null, { isSiteOwner: true }))).toBe(false);
    expect(mayReadReport({ ...scope("s1", null), ownerId: null }, reader(null, { isSiteOwner: true }))).toBe(false);
    expect(mayReadReport({ ...scope("s1", "x"), ownerId: "x" }, reader(null))).toBe(false);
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
