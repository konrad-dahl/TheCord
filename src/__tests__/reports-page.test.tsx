// The queue of reports: a server's (its owner and moderators) and the site's own (the site's owner). A guest, a stranger and,
// for the site's queue, everyone but the site's owner get the "no access" page and no report is read for them. A report about
// the reader is left out of their queue, in both languages, and no email address reaches the page.
import { randomUUID } from "node:crypto";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { toB64u } from "@/lib/e2ee/bytes";
import { encodeBody } from "@/lib/e2ee/dm-protocol";
import { TERMS_VERSION } from "@/lib/terms";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ reports: [] as Row[] }));
const reads = vi.hoisted(() => ({ findMany: vi.fn() }));

vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn(), useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ getAuthenticatedUser: vi.fn(), redirectToSignIn: vi.fn() }));
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // No report about the owner of a server (reports-api.test.ts has those)
    $queryRaw: vi.fn(async () => []),
    server: { findUnique: vi.fn(async () => ({ name: "Crew" })) },
    // A person who is out is asked for a ban to read why; none here, so the page says "no access" as it always did
    ban: { findUnique: vi.fn(async () => null) },
    report: {
      findMany: reads.findMany.mockImplementation(async ({ where }: { where: Row }) =>
        state.reports.filter((r) => {
          if (r.serverId !== where.serverId) return false;
          const handled = where.handledAt !== null;
          if ((r.handledAt !== null) !== handled) return false;
          const viewerId = ((where.OR as Row[])[1].targetUserId as { not: string }).not;
          return r.targetUserId === null || r.targetUserId !== viewerId;
        }),
      ),
    },
  },
}));

import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import ReportsPage from "@/site/pages/ReportsPage";

const at = new Date("2026-12-15T12:00:00Z");
const me = { id: "u-me", clerkId: "user_me", email: "me@example.test", name: "Me", termsVersion: TERMS_VERSION, termsAcceptedAt: at };
const person = (id: string, name: string) => ({ id, name, email: `${name.toLowerCase()}@private.example`, avatarId: null });
const bob = person("u-bob", "Bob");
const gus = person("u-gus", "Gus");

/** What the server keeps of a reported message: the signed bytes the reporter's device sent, as JSON (lib/e2ee-server/report-evidence.ts). */
const evidenceOf = (text: string) => Buffer.from(JSON.stringify({ content: toB64u(encodeBody({ k: "msg", id: randomUUID(), ts: at.getTime(), text })) }));
/** A report of a person: no message, so no evidence and no commitment. */
const ofPerson = { e2eeMessageId: null, evidence: null, evidenceExpiresAt: null, commitment: null };

let seq = 0;
/** A report of a message, with the text its evidence holds. */
function report({ text = `<b>text ${seq + 1}</b>`, ...over }: Row & { text?: string } = {}): Row {
  seq += 1;
  return {
    id: `r${seq}`,
    serverId: "s1",
    reason: "HARASSMENT",
    note: null,
    createdAt: new Date(at.getTime() + seq * 1000),
    handledAt: null,
    targetUserId: bob.id,
    e2eeMessageId: `m${seq}`,
    evidence: evidenceOf(text),
    evidenceExpiresAt: new Date(Date.now() + 60_000),
    commitment: Buffer.from("commitment"),
    reporter: gus,
    handledBy: null,
    targetUser: bob,
    ...over,
  };
}

const memberAs = (role: "OWNER" | "MODERATOR" | "GUEST" | null) =>
  vi.mocked(getServerMember).mockResolvedValue((role ? { id: "m-me", userId: me.id, serverId: "s1", role, server: { id: "s1", name: "Crew" } } : null) as never);

async function render(lang: Lang, { server = true, show }: { server?: boolean; show?: string } = {}) {
  const page = (await ReportsPage({
    lang,
    params: server ? Promise.resolve({ id: "s1" }) : undefined,
    searchParams: Promise.resolve({ show }),
  })) as ReactElement;
  return renderToStaticMarkup(<I18nProvider lang={lang}>{page}</I18nProvider>);
}

beforeEach(() => {
  seq = 0;
  state.reports = [];
  reads.findMany.mockClear();
  vi.unstubAllEnvs();
  vi.mocked(redirectToSignIn).mockClear();
  vi.mocked(getAuthenticatedUser).mockResolvedValue(me as never);
  memberAs("MODERATOR");
});

describe.each(["en", "sv"] as const)("a server's queue (%s)", (lang) => {
  const s = dictionary[lang].safety;

  it.each(["MODERATOR", "OWNER"] as const)("lists the open reports for %s, oldest first, with what was reported", async (role) => {
    memberAs(role);
    state.reports = [report({ note: "again and again" }), report({ reason: "SPAM", ...ofPerson })];
    const html = await render(lang);
    expect(html).toContain(s.reasons.HARASSMENT);
    expect(html).toContain(s.reasons.SPAM);
    expect(html.indexOf("again and again")).toBeGreaterThan(-1);
    expect(html).toContain("Gus");
    expect(html).toContain("Bob");
    expect(html).toContain("Crew");
    // The reported text is a text node: markup in it is shown as the characters it is
    expect(html).toContain("&lt;b&gt;text 1&lt;/b&gt;");
    expect(html).not.toContain("<b>text 1</b>");
    // A report of a person has no text and says what it is
    expect(html).toContain(s.reportedPersonKind);
    expect(html).not.toContain("text 2");
    expect(html).not.toContain("private.example");
    expect(html).not.toContain("example.test");
    expect(reads.findMany.mock.calls[0][0].where.serverId).toBe("s1");
  });

  it.each([["a guest", "GUEST"], ["a stranger", null]] as const)("shows %s the no-access page and reads no report", async (_who, role) => {
    memberAs(role);
    state.reports = [report()];
    const html = await render(lang);
    expect(html).toContain(s.noAccessTitle);
    expect(html).toContain(s.noAccessText);
    expect(html).not.toContain("text 1");
    expect(reads.findMany).not.toHaveBeenCalled();
  });

  it("leaves out a report about the reader, and says there is nothing when that is all there is", async () => {
    state.reports = [report({ targetUserId: me.id, targetUser: person(me.id, "Me"), text: "about the reader" })];
    const html = await render(lang);
    expect(html).not.toContain("about the reader");
    expect(html).toContain(s.openEmpty);
  });

  it("lists the handled ones on the other tab, with who handled them", async () => {
    state.reports = [report({ text: "closed one", handledAt: new Date(at.getTime() + 99000), handledBy: { name: "Mo" } }), report({ text: "still open" })];
    const html = await render(lang, { show: "handled" });
    expect(html).toContain("closed one");
    expect(html).not.toContain("still open");
    expect(html).toContain(s.handledBy("Mo"));
    expect(html).not.toContain(s.markHandled);
    expect((await render(lang)).toString()).toContain(s.markHandled);
  });

  it("names an account that is gone as Deleted user", async () => {
    state.reports = [report({ reporter: null, targetUser: null, targetUserId: null })];
    expect(await render(lang)).toContain(s.deletedUser);
  });

  it("says that a message's text is gone once its evidence is past its date or deleted, and keeps the report", async () => {
    state.reports = [report({ evidenceExpiresAt: new Date(Date.now() - 1000), text: "overdue words" }), report({ evidence: null, reason: "SPAM" })];
    const html = await render(lang);
    expect(html).not.toContain("overdue words");
    expect(html.split(s.evidenceExpired)).toHaveLength(3);
    expect(html).toContain(s.reasons.HARASSMENT);
    expect(html).toContain(s.reasons.SPAM);
  });
});

describe("the site's queue", () => {
  it("is for the site's owner alone", async () => {
    state.reports = [report({ serverId: null, text: "a direct message" })];
    vi.stubEnv("SITE_OWNER_CLERK_IDS", "user_someone_else");
    expect(await render("en", { server: false })).toContain(dictionary.en.safety.siteNoAccessText);
    expect(reads.findMany).not.toHaveBeenCalled();

    vi.stubEnv("SITE_OWNER_CLERK_IDS", "user_me");
    const html = await render("sv", { server: false });
    expect(html).toContain("a direct message");
    expect(html).toContain(dictionary.sv.safety.siteReportsTitle);
    expect(reads.findMany.mock.calls[0][0].where.serverId).toBeNull();
  });

  it("shows nothing to a person who runs the site when the report is about them", async () => {
    vi.stubEnv("SITE_OWNER_CLERK_IDS", "user_me");
    state.reports = [report({ serverId: null, targetUserId: me.id, text: "about the site's owner" })];
    expect(await render("en", { server: false })).not.toContain("about the site's owner");
  });

  it("is not read by a moderator of a server just for being one", async () => {
    state.reports = [report({ serverId: null })];
    memberAs("OWNER");
    expect(await render("en", { server: false })).toContain(dictionary.en.safety.siteNoAccessText);
  });
});

describe("signing in", () => {
  it("sends a visitor who is not signed in to sign in, and reads nothing", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null as never);
    await render("en");
    expect(redirectToSignIn).toHaveBeenCalledWith("/en/servers/s1/reports");
    expect(reads.findMany).not.toHaveBeenCalled();
  });
});
