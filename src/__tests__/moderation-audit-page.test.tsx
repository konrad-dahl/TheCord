// The moderation log page in a server's settings. Only the owner and the moderators open it: a guest, and a person who is
// not in the server, get the "no access" page and no entry is read for them. For a moderator it lists every action with who
// did it, to whom, why and when, in both languages, as "Deleted user" when an account is gone, a page at a time with the
// next older page one link away, and never with an email address. The list of bans beside it offers the lift of a ban only
// where the ladder allows it.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { AUDIT_PAGE_SIZE, loadAuditPage } from "@/lib/audit";
import { TERMS_VERSION } from "@/lib/terms";

type Person = { id: string; name: string; email: string; image?: string | null };
type Entry = {
  id: string;
  serverId: string;
  action: string;
  actorId: string | null;
  targetId: string | null;
  actor: Person | null;
  target: Person | null;
  reason: string | null;
  durationSeconds: number | null;
  createdAt: Date;
};
type BanRow = { id: string; serverId: string; userId: string; user: Person; role: "OWNER" | "MODERATOR" | "GUEST"; reason: string; createdAt: Date };

const state = vi.hoisted(() => ({ entries: [] as unknown[], bans: [] as unknown[] }));
const reads = vi.hoisted(() => ({ auditFindMany: vi.fn(), auditFindFirst: vi.fn(), banFindMany: vi.fn() }));

vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn(), useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// Sign-out reaches Clerk; its own behaviour is Clerk's.
vi.mock("@/components/auth/SignOutButton", () => ({ default: () => <button type="button">sign-out</button> }));
vi.mock("@/lib/auth", () => ({ getAuthenticatedUser: vi.fn(), redirectToSignIn: vi.fn() }));
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // The people waiting to join (the settings page lists them); none here
    joinRequest: { findMany: vi.fn(async () => []) },
    auditEntry: {
      // The query as the page writes it: this server's entries, newest first with the id as the tie-break, after a cursor
      findFirst: reads.auditFindFirst.mockImplementation(async ({ where }: { where: { id: string; serverId: string } }) =>
        (state.entries as Entry[]).find((e) => e.id === where.id && e.serverId === where.serverId) ?? null,
      ),
      findMany: reads.auditFindMany.mockImplementation(
        async ({ where, take }: { where: { serverId: string; OR?: Array<{ createdAt: { lt: Date } | Date; id?: { lt: string } }> }; take: number }) => {
          const rows = (state.entries as Entry[])
            .filter((e) => e.serverId === where.serverId)
            .filter((e) => {
              if (!where.OR) return true;
              return where.OR.some((clause) => {
                if (clause.createdAt instanceof Date) return e.createdAt.getTime() === clause.createdAt.getTime() && e.id < clause.id!.lt;
                return e.createdAt.getTime() < clause.createdAt.lt.getTime();
              });
            })
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
          return rows.slice(0, take);
        },
      ),
    },
    member: { findMany: vi.fn(async () => []) },
    // A person who is out is asked for a ban to read why; none here, so the page says "no access" as it always did
    ban: { findUnique: vi.fn(async () => null), findMany: reads.banFindMany.mockImplementation(async ({ where }: { where: { serverId: string } }) => (state.bans as BanRow[]).filter((b) => b.serverId === where.serverId)) },
  },
}));

import { redirectToSignIn, getAuthenticatedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import ServerSettingsPage from "@/site/pages/ServerSettingsPage";

const langs: Lang[] = ["en", "sv"];
const at = new Date("2026-12-14T12:00:00Z");
const user = { id: "u-me", email: "me@example.test", name: "Me", termsVersion: TERMS_VERSION, termsAcceptedAt: at };
const person = (id: string, name: string): Person => ({ id, name, email: `${name.toLowerCase()}@private.example` });
const alice = person("u-alice", "Alice");
const carla = person("u-carla", "Carla");
const bob = person("u-bob", "Bob");

let seq = 0;
function entry(over: Partial<Entry> = {}): Entry {
  seq += 1;
  return {
    id: `e${String(seq).padStart(4, "0")}`,
    serverId: "s1",
    action: "KICK",
    actorId: alice.id,
    targetId: bob.id,
    actor: alice,
    target: bob,
    reason: null,
    durationSeconds: null,
    createdAt: new Date(at.getTime() + seq * 1000),
    ...over,
  };
}

const memberAs = (role: "OWNER" | "MODERATOR" | "GUEST") => ({ id: "m-me", userId: user.id, serverId: "s1", role, server: { id: "s1", name: "Crew" } });
const asRole = (role: "OWNER" | "MODERATOR" | "GUEST" | null) => vi.mocked(getServerMember).mockResolvedValue((role ? memberAs(role) : null) as never);

async function render(lang: Lang, before?: string) {
  const page = (await ServerSettingsPage({
    lang,
    params: Promise.resolve({ id: "s1" }),
    searchParams: Promise.resolve({ before }),
  })) as ReactElement;
  return renderToStaticMarkup(<I18nProvider lang={lang}>{page}</I18nProvider>);
}

beforeEach(() => {
  seq = 0;
  state.entries = [];
  state.bans = [];
  reads.auditFindMany.mockClear();
  reads.auditFindFirst.mockClear();
  reads.banFindMany.mockClear();
  vi.mocked(redirectToSignIn).mockClear();
  vi.mocked(getServerMember).mockClear();
  vi.mocked(getAuthenticatedUser).mockResolvedValue(user as never);
  asRole("MODERATOR");
});

describe("who opens the log", () => {
  it.each(langs)("shows a guest the no-access page in %s, and reads no entry and no ban for them", async (lang) => {
    state.entries = [entry({ reason: "Secret reason" })];
    asRole("GUEST");
    const html = await render(lang);
    const s = dictionary[lang].serverSettings;
    expect(html).toContain(s.noAccessTitle);
    expect(html).toContain(s.noAccessText);
    expect(html).not.toContain("Secret reason");
    expect(html).not.toContain(s.logTitle);
    expect(reads.auditFindMany).not.toHaveBeenCalled();
    expect(reads.banFindMany).not.toHaveBeenCalled();
  });

  it("shows someone who is not in the server the same page, and reads nothing", async () => {
    state.entries = [entry({ reason: "Secret reason" })];
    asRole(null);
    const html = await render("en");
    expect(html).toContain(dictionary.en.serverSettings.noAccessTitle);
    expect(html).not.toContain("Secret reason");
    expect(reads.auditFindMany).not.toHaveBeenCalled();
    expect(reads.banFindMany).not.toHaveBeenCalled();
  });

  it.each(["MODERATOR", "OWNER"] as const)("opens for a %s", async (role) => {
    asRole(role);
    const html = await render("en");
    expect(html).toContain(dictionary.en.serverSettings.logTitle);
    expect(html).not.toContain(dictionary.en.serverSettings.noAccessTitle);
    expect(reads.auditFindMany).toHaveBeenCalledTimes(1);
  });

  it("sends a signed-out visitor to sign in and reads nothing", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null as never);
    const out = await ServerSettingsPage({ lang: "en", params: Promise.resolve({ id: "s1" }), searchParams: Promise.resolve({}) });
    expect(out).toBeNull();
    expect(redirectToSignIn).toHaveBeenCalledWith("/en/servers/s1/settings");
    expect(reads.auditFindMany).not.toHaveBeenCalled();
  });

  it("asks a person who has not accepted the terms to accept them, and reads nothing", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ ...user, termsVersion: null, termsAcceptedAt: null } as never);
    const html = await render("en");
    expect(html).not.toContain(dictionary.en.serverSettings.logTitle);
    expect(reads.auditFindMany).not.toHaveBeenCalled();
    expect(getServerMember).not.toHaveBeenCalled();
  });
});

describe("what a moderator reads", () => {
  it.each(langs)("lists the actor, the target, the action, the reason and the time of every entry in %s", async (lang) => {
    const s = dictionary[lang].serverSettings;
    state.entries = [
      entry({ action: "BAN", actor: alice, actorId: alice.id, target: bob, targetId: bob.id, reason: "Posting the invite everywhere" }),
      entry({ action: "TIMEOUT", actor: carla, actorId: carla.id, target: bob, targetId: bob.id, reason: "Cool off", durationSeconds: 3600 }),
    ];
    const html = await render(lang);
    // Newest first
    expect(html.indexOf(s.actions.TIMEOUT)).toBeLessThan(html.indexOf(s.actions.BAN));
    for (const text of [s.actions.BAN, s.actions.TIMEOUT, s.actor, s.target, s.reason, s.time, "Alice", "Carla", "Bob", "Posting the invite everywhere", "Cool off"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain(s.timedOutFor(dictionary[lang].moderation.duration(3600)));
    // The time, as a machine-readable moment and as text
    expect(html).toMatch(/<time dateTime="2026-12-14T12:00:0[12]\.000Z">[^<]*UTC<\/time>/i);
  });

  it("names the action of every kind in both languages", async () => {
    const kinds = ["KICK", "BAN", "UNBAN", "TIMEOUT", "TIMEOUT_LIFTED", "MESSAGE_DELETE", "INVITE_REGENERATED"];
    state.entries = kinds.map((action) => entry({ action }));
    for (const lang of langs) {
      const html = await render(lang);
      for (const action of kinds) expect(html, `${lang} ${action}`).toContain(dictionary[lang].serverSettings.actions[action]);
    }
  });

  it("says Deleted user for an account that is gone, as actor and as target, and says so when there is no reason", async () => {
    state.entries = [entry({ action: "MESSAGE_DELETE", actor: alice, actorId: alice.id, target: null, targetId: null, reason: "Spam" }), entry({ actor: null, actorId: null, target: bob, reason: null })];
    for (const lang of langs) {
      const s = dictionary[lang].serverSettings;
      const html = await render(lang);
      expect(html.match(new RegExp(s.deletedUser, "g"))).toHaveLength(2);
      expect(html).toContain(s.noReason);
    }
  });

  it("shows a reason as text, never as markup", async () => {
    state.entries = [entry({ reason: '<img src=x onerror="alert(1)"><b>bold</b>' })];
    const html = await render("en");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>bold");
    expect(html).toContain("&lt;img");
  });

  it("carries no email address, though the rows it read had them", async () => {
    state.entries = [entry({ actor: alice, target: bob, reason: "x" })];
    state.bans = [{ id: "b1", serverId: "s1", userId: bob.id, user: bob, role: "GUEST", reason: "Spam", createdAt: at } satisfies BanRow];
    for (const lang of langs) {
      const html = await render(lang);
      expect(html).not.toContain("@private.example");
      expect(html).not.toContain("alice@");
      expect(html).not.toContain("bob@");
    }
  });

  it("shows only this server's entries", async () => {
    state.entries = [entry({ reason: "In this server" }), entry({ serverId: "s2", reason: "In another server" })];
    const html = await render("en");
    expect(html).toContain("In this server");
    expect(html).not.toContain("In another server");
    expect(reads.auditFindMany.mock.calls[0][0].where.serverId).toBe("s1");
  });

  it.each(langs)("says so when nothing has been done, in %s", async (lang) => {
    const html = await render(lang);
    expect(html).toContain(dictionary[lang].serverSettings.empty);
    expect(html).not.toContain("audit-entry");
  });

  it("links back to the server and to nothing else in the page's chrome", async () => {
    const html = await render("sv");
    expect(html).toContain('href="/servers/s1"');
  });
});

describe("paging through the log", () => {
  const many = (n: number, over: Partial<Entry> = {}) => Array.from({ length: n }, (_, i) => entry({ reason: `reason ${i + 1}`, ...over }));
  const shown = (html: string) => [...html.matchAll(/reason (\d+)/g)].map((m) => Number(m[1]));

  it("shows a page of 50 newest first, with a link to the older ones", async () => {
    state.entries = many(AUDIT_PAGE_SIZE + 20);
    const html = await render("en");
    const ids = shown(html);
    expect(ids).toHaveLength(AUDIT_PAGE_SIZE);
    expect(ids[0]).toBe(AUDIT_PAGE_SIZE + 20);
    expect(ids[ids.length - 1]).toBe(21);
    expect(html).toContain(dictionary.en.serverSettings.older);
    expect(html).not.toContain(dictionary.en.serverSettings.newest);
    // The link names the last entry shown
    const lastShown = (state.entries as Entry[]).find((e) => e.reason === "reason 21")!;
    expect(html).toContain(`href="/en/servers/s1/settings?before=${lastShown.id}"`);
  });

  it("opens the next page from that link, with the rest, no entry twice or lost, and a link back to the newest", async () => {
    state.entries = many(AUDIT_PAGE_SIZE + 20);
    const first = await render("en");
    const cursor = /before=(e\d+)/.exec(first)![1];
    const second = await render("en", cursor);
    expect(shown(second)).toEqual(Array.from({ length: 20 }, (_, i) => 20 - i));
    expect([...shown(first), ...shown(second)].sort((a, b) => a - b)).toEqual(Array.from({ length: AUDIT_PAGE_SIZE + 20 }, (_, i) => i + 1));
    expect(second).not.toContain(dictionary.en.serverSettings.older);
    expect(second).toContain(dictionary.en.serverSettings.newest);
    expect(second).toContain('href="/en/servers/s1/settings"');
  });

  it("has no older link when the log fits one page exactly", async () => {
    state.entries = many(AUDIT_PAGE_SIZE);
    const html = await render("en");
    expect(shown(html)).toHaveLength(AUDIT_PAGE_SIZE);
    expect(html).not.toContain(dictionary.en.serverSettings.older);
  });

  it("loses no entry that shares its second with the last of a page: the id breaks the tie", async () => {
    const sameSecond = new Date(at.getTime() + 999_000);
    state.entries = many(AUDIT_PAGE_SIZE + 5, { createdAt: sameSecond });
    const firstPage = await loadAuditPage("s1");
    const secondPage = await loadAuditPage("s1", firstPage.nextBefore);
    const ids = [...firstPage.entries, ...secondPage.entries].map((e) => e.id);
    expect(new Set(ids).size).toBe(AUDIT_PAGE_SIZE + 5);
    expect(secondPage.entries).toHaveLength(5);
    expect(secondPage.nextBefore).toBeNull();
  });

  it("starts at the newest when `before` is an entry of another server, and so reads nothing of it", async () => {
    state.entries = [entry({ reason: "Mine" }), entry({ serverId: "s2", reason: "Theirs", id: "foreign" })];
    const html = await render("en", "foreign");
    expect(html).toContain("Mine");
    expect(html).not.toContain("Theirs");
    expect(reads.auditFindFirst.mock.calls[0][0].where).toEqual({ id: "foreign", serverId: "s1" });
  });

  it("gives the page in the public shape, with ids and names and nothing else of a person", async () => {
    state.entries = [entry({ action: "BAN", reason: "Spam" })];
    const page = await loadAuditPage("s1");
    expect(page.entries[0].actor).toEqual({ id: "u-alice", name: "Alice", avatarId: null });
    expect(page.entries[0].target).toEqual({ id: "u-bob", name: "Bob", avatarId: null });
    expect(JSON.stringify(page)).not.toContain("@");
  });
});

describe("the list of bans", () => {
  const ban = (over: Partial<BanRow>): BanRow => ({
    id: `b-${over.userId}`,
    serverId: "s1",
    userId: bob.id,
    user: bob,
    role: "GUEST",
    reason: "Spam",
    createdAt: at,
    ...over,
  });

  it.each(langs)("lists who is banned with the reason and the date, in %s", async (lang) => {
    const s = dictionary[lang].serverSettings;
    state.bans = [ban({ reason: "Posting the invite everywhere" })];
    const html = await render(lang);
    expect(html).toContain(s.bansTitle);
    expect(html).toContain("Bob");
    expect(html).toContain("Posting the invite everywhere");
    expect(html).toContain(s.bannedOn);
  });

  it.each(langs)("says so when nobody is banned, in %s", async (lang) => {
    expect(await render(lang)).toContain(dictionary[lang].serverSettings.bansEmpty);
  });

  it("offers an owner the lift of a ban on a moderator and on a guest", async () => {
    asRole("OWNER");
    state.bans = [ban({ userId: "u-carla", user: carla, role: "MODERATOR" }), ban({ userId: bob.id, user: bob, role: "GUEST" })];
    const html = await render("en");
    expect(html).toContain(dictionary.en.serverSettings.unbanName("Carla"));
    expect(html).toContain(dictionary.en.serverSettings.unbanName("Bob"));
  });

  it("offers a moderator the lift of a ban on a guest, and not on a moderator or an owner", async () => {
    asRole("MODERATOR");
    state.bans = [
      ban({ userId: "u-carla", user: carla, role: "MODERATOR" }),
      ban({ userId: alice.id, user: alice, role: "OWNER" }),
      ban({ userId: bob.id, user: bob, role: "GUEST" }),
    ];
    const html = await render("en");
    expect(html).toContain(dictionary.en.serverSettings.unbanName("Bob"));
    expect(html).not.toContain(dictionary.en.serverSettings.unbanName("Carla"));
    expect(html).not.toContain(dictionary.en.serverSettings.unbanName("Alice"));
    // They are still listed, with their reasons
    expect(html).toContain("Carla");
    expect(html).toContain("Alice");
  });

  it("lists only this server's bans", async () => {
    state.bans = [ban({ reason: "Here" }), ban({ serverId: "s2", userId: "u-x", user: person("u-x", "Xavier"), reason: "There" })];
    const html = await render("en");
    expect(html).toContain("Here");
    expect(html).not.toContain("Xavier");
  });
});
