// @vitest-environment node
// Moderation as personal data: both policies say what is stored, who sees it, how long it stays and what the export and
// the deletion do with it; the pages carry it; the Swedish and English texts agree; the guidelines, the terms and the
// table of who can do what describe the ladder the server enforces; the export holds the person's own bans, time-outs
// and actions and names nobody else; and docs/privacy-and-data.md says the same.
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";
import { legalTexts } from "@/i18n/legal";
import PrivacyPage from "@/site/pages/PrivacyPage";

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", async () => {
  const getAuthenticatedUser = vi.fn();
  return { getAuthenticatedUser, getVerifiedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }) };
});
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", async () => ({
  prisma: {
    ...(await import("./fake-account-records")).createAccountRecords().models,
    user: { findUnique: vi.fn() },
    message: { findMany: vi.fn(async () => []) },
    directMessage: { findMany: vi.fn() },
    attachment: { findMany: vi.fn() },
    ban: { findMany: vi.fn() },
    userBlock: { findMany: vi.fn(async () => []) },
    report: { findMany: vi.fn(async () => []) },
    timeout: { findMany: vi.fn() },
    auditEntry: { findMany: vi.fn() },
  },
}));

import { getAuthenticatedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { GET as EXPORT } from "@/app/api/user/export/route";

const find = (doc: LegalDoc, title: RegExp) => {
  const found = doc.sections.find((candidate) => title.test(candidate.title));
  expect(found, String(title)).toBeDefined();
  return JSON.stringify(found);
};

const names: Record<Lang, { stored: RegExp; why: RegExp; sees: RegExp; keeps: RegExp; export: RegExp; rights: RegExp; moderation: RegExp }> = {
  en: { stored: /What we store/, why: /Why we process/, sees: /Who sees what/, keeps: /How long we keep/, export: /Export and deletion/, rights: /Your rights/, moderation: /\*\*Moderation/ },
  sv: { stored: /Vilka uppgifter vi sparar/, why: /Varför vi behandlar/, sees: /Vem som ser vad/, keeps: /Hur länge vi sparar/, export: /Exportera och radera/, rights: /Dina rättigheter/, moderation: /\*\*Moderering/ },
};

describe.each(["en", "sv"] as Lang[])("the privacy policy in %s", (lang) => {
  const policy = legalTexts[lang].privacy;
  const n = names[lang];
  const sv = lang === "sv";

  it("lists what a ban, a time-out and a moderation entry hold, and that the log keeps no message text", () => {
    const stored = find(policy, n.stored);
    expect(stored).toMatch(n.moderation);
    expect(stored).toMatch(sv ? /modereringslogg/ : /moderation log/);
    expect(stored).toMatch(sv ? /vilken roll personen hade/ : /role the person had/);
    expect(stored).toMatch(sv ? /Loggen innehåller ingen meddelandetext/ : /The log holds no message text/);
  });

  it("gives the legal basis of the log, the bans and the time-outs", () => {
    expect(find(policy, n.why)).toMatch(sv ? /bannlysningar, tystningar, moderationsloggen/ : /bans, time-outs, the moderation log/);
    expect(find(policy, n.rights)).toMatch(sv ? /Att hålla ordning i en server/ : /Keeping order in a server/);
  });

  it("says who reads the log: the owner and the moderators of that server, and nobody else", () => {
    const sees = find(policy, n.sees);
    expect(sees).toMatch(n.moderation);
    expect(sees).toMatch(sv ? /serverns ägare och moderatorer i dess inställningar och av ingen annan/ : /the owner and the moderators of that server in its settings, and by nobody else/);
    expect(sees).toMatch(sv ? /får veta det, med orsaken/ : /is told so, with the reason/);
  });

  it("says how long a ban, a time-out and the log stay, and what deleting the account does to the entries", () => {
    const keeps = find(policy, n.keeps);
    expect(keeps).toMatch(sv ? /\*\*Bannlysningar och tystningar:\*\*/ : /\*\*Bans and time-outs:\*\*/);
    expect(keeps).toMatch(sv ? /\*\*Moderationslogg:\*\* så länge servern finns/ : /\*\*Moderation log:\*\* as long as the server exists/);
    expect(keeps).toMatch(sv ? /visas som Raderad användare/ : /show as Deleted user/);
  });

  it("names the moderation in the export and in the deletion", () => {
    const text = find(policy, n.export);
    expect(text).toMatch(sv ? /moderering som rör dig/ : /the moderation that concerns you/);
    expect(text).toMatch(sv ? /bannlysningarna och tystningarna du står under/ : /the bans and time-outs you are under/);
    expect(text).toMatch(sv ? /modereringslogg som nämner dig ligger kvar utan koppling till dig/ : /moderation log that name you stay there with no link to you/);
  });
});

describe("the policy in both languages", () => {
  it("has the same sections, blocks and list lengths", () => {
    const shape = (doc: LegalDoc) => doc.sections.map((s) => s.blocks.map((b) => (Array.isArray(b) ? b.length : 0)));
    expect(shape(legalTexts.sv.privacy)).toEqual(shape(legalTexts.en.privacy));
  });

  it("puts the moderation bullet in the same place of the lists in the sections that hold one", () => {
    // section 0 is the short summary, 1 the controller
    for (const index of [2, 4]) {
      const at = (lang: Lang) => legalTexts[lang].privacy.sections[index].blocks.flat().findIndex((line) => names[lang].moderation.test(line));
      expect(at("en"), `section ${index}`).toBeGreaterThan(-1);
      expect(at("sv"), `section ${index}`).toBe(at("en"));
    }
  });
});

describe("the pages", () => {
  it.each([
    ["en", "<strong>Moderation:</strong>", "and by nobody else"],
    ["sv", "<strong>Moderering:</strong>", "och av ingen annan"],
  ] as [Lang, string, string][])("/en/privacy and /integritet show the moderation, in %s", (lang, heading, sentence) => {
    const html = renderToStaticMarkup(<PrivacyPage lang={lang} />);
    expect(html).toContain(heading);
    expect(html).toContain(sentence);
  });
});

describe.each(["en", "sv"] as Lang[])("the guidelines, the terms and the table of roles in %s", (lang) => {
  const d = dictionary[lang];
  const sv = lang === "sv";

  it("says that moderators ban and time out members, not only remove them, and keep a reason", () => {
    const guidelines = JSON.stringify(legalTexts[sv ? "sv" : "en"].guidelines);
    expect(guidelines).toMatch(sv ? /ta bort, bannlysa och tysta medlemmar/ : /remove, ban and time out members/);
    expect(guidelines).toMatch(sv ? /sparas i serverns modereringslogg/ : /kept in the server's moderation log/);
    expect(JSON.stringify(legalTexts[sv ? "sv" : "en"].terms)).toMatch(sv ? /bannlysa och tysta medlemmar efter sin roll/ : /remove, ban and time out members according to their role/);
  });

  it("lists the moderation in the table of who can do what, and a moderator no longer deletes a moderator's message", () => {
    const row = (pattern: RegExp) => d.landing.abilities.find((ability) => pattern.test(ability.action));
    expect(row(sv ? /^Radera meddelanden från moderatorer/ : /^Delete messages from moderators/)!.allowed).toEqual([true, false, false]);
    expect(row(sv ? /^Radera meddelanden från gäster/ : /^Delete messages from guests/)!.allowed).toEqual([true, true, false]);
    expect(row(sv ? /bannlysa eller tysta en gäst/ : /ban or time out a guest/)!.allowed).toEqual([true, true, false]);
    expect(row(sv ? /bannlysa eller tysta en moderator/ : /ban or time out a moderator/)!.allowed).toEqual([true, false, false]);
    expect(row(sv ? /moderationsloggen/ : /moderation log/)!.allowed).toEqual([true, true, false]);
  });
});

describe("the export of a person's moderation", () => {
  const at = new Date("2026-12-14T12:00:00Z");
  const me = { id: "u-me", email: "me@example.test", name: "Me" };
  const server = { id: "s1", name: "Crew" };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuthenticatedUser).mockResolvedValue(me as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      ...me,
      createdAt: at,
      termsVersion: null,
      termsAcceptedAt: null,
      memberships: [],
      reactions: [],
      mentions: [],
      servers: [],
    } as never);
    vi.mocked(prisma.directMessage.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.attachment.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.ban.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.timeout.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.auditEntry.findMany).mockResolvedValue([] as never);
  });

  const exported = async () => {
    const res = await EXPORT(new NextRequest("http://localhost/api/user/export"));
    expect(res.status).toBe(200);
    return res.json();
  };

  it("is empty for a person nothing has been done to", async () => {
    expect((await exported()).moderation).toEqual({ bans: [], timeouts: [], actions: [], account: [] });
  });

  it("asks only for the person's own rows: the bans and time-outs on them, and the entries they acted in or were the target of", async () => {
    await exported();
    expect(vi.mocked(prisma.ban.findMany).mock.calls[0][0]!.where).toEqual({ userId: "u-me" });
    expect(vi.mocked(prisma.timeout.findMany).mock.calls[0][0]!.where).toEqual({ userId: "u-me" });
    expect(vi.mocked(prisma.auditEntry.findMany).mock.calls[0][0]!.where).toEqual({ OR: [{ actorId: "u-me" }, { targetId: "u-me" }] });
  });

  it("lists the ban, the time-out and the actions, each with the server, the reason and the time", async () => {
    vi.mocked(prisma.ban.findMany).mockResolvedValue([{ role: "GUEST", reason: "Spam", createdAt: at, server }] as never);
    vi.mocked(prisma.timeout.findMany).mockResolvedValue([{ until: new Date("2026-12-14T13:00:00Z"), reason: "Cool off", createdAt: at, server }] as never);
    vi.mocked(prisma.auditEntry.findMany).mockResolvedValue([
      { action: "BAN", reason: "Spam", durationSeconds: null, createdAt: at, actorId: "u-mod", targetId: "u-me", server },
      { action: "TIMEOUT", reason: "Cool off", durationSeconds: 3600, createdAt: at, actorId: "u-me", targetId: "u-other", server },
    ] as never);
    const { moderation } = await exported();
    expect(moderation.bans).toEqual([{ serverId: "s1", serverName: "Crew", role: "GUEST", reason: "Spam", bannedAt: at.toISOString() }]);
    expect(moderation.timeouts).toEqual([
      { serverId: "s1", serverName: "Crew", reason: "Cool off", issuedAt: at.toISOString(), until: "2026-12-14T13:00:00.000Z" },
    ]);
    expect(moderation.actions).toEqual([
      { serverId: "s1", serverName: "Crew", action: "BAN", asActor: false, asTarget: true, reason: "Spam", durationSeconds: null, at: at.toISOString() },
      { serverId: "s1", serverName: "Crew", action: "TIMEOUT", asActor: true, asTarget: false, reason: "Cool off", durationSeconds: 3600, at: at.toISOString() },
    ]);
  });

  it("names nobody else and holds no address, though the rows it read carried both", async () => {
    vi.mocked(prisma.auditEntry.findMany).mockResolvedValue([
      {
        action: "KICK",
        reason: null,
        durationSeconds: null,
        createdAt: at,
        actorId: "u-mod",
        targetId: "u-me",
        server,
        actor: { id: "u-mod", name: "Moderator Mia", email: "mia@private.example" },
        target: { id: "u-me", name: "Me", email: "me@example.test" },
      },
    ] as never);
    const text = JSON.stringify((await exported()).moderation);
    expect(text).not.toContain("Mia");
    expect(text).not.toContain("private.example");
    expect(text).not.toContain("u-mod");
    expect(text).not.toContain("me@example.test");
  });
});

describe("the privacy page of the docs", () => {
  const readme = readFileSync("docs/privacy-and-data.md", "utf8");
  const privacy = readme.slice(readme.indexOf("## Privacy and data"), readme.indexOf("## Guidelines, reporting"));

  it("names the three tables, the export block and what the deletion leaves", () => {
    expect(privacy).toMatch(/`Ban`/);
    expect(privacy).toMatch(/`Timeout`/);
    expect(privacy).toMatch(/`AuditEntry`/);
    expect(privacy).toMatch(/`moderation`/);
    expect(privacy).toMatch(/set to null, so they read "Deleted user"/);
  });
});
