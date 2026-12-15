// @vitest-environment node
// Joining through an invite link, and the page a banned person lands on. The join action (the POST behind the invite card)
// checks the ban list before it adds anyone, and the invite page shows a banned account the reason in the page's language;
// a kicked person is not banned (a kick leaves no mark), and lifting the ban lets the person in again. The server's own page says the same to a banned person.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { TERMS_VERSION } from "@/lib/terms";

const { db } = await vi.hoisted(async () => {
  const { createFakeModeration } = await import("./fake-moderation-db");
  return { db: createFakeModeration() };
});

vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn(), useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/stored-limits", () => ({ storedRateRefusal: vi.fn(async () => null) }));
vi.mock("@/lib/auth", async () => {
  const { NextResponse } = await import("next/server");
  const { hasAcceptedTerms } = await import("@/lib/terms");
  const getAuthenticatedUser = vi.fn();
  return {
    getAuthenticatedUser,
    redirectToSignIn: vi.fn(),
    // The terms gate the route reads the person through: no person, or the refusal of a person who has not accepted
    getAcceptedUser: async () => {
      const user = await getAuthenticatedUser();
      if (!user) return { user: null, refusal: null };
      if (!hasAcceptedTerms(user)) return { user: null, refusal: NextResponse.json({ error: "terms_required" }, { status: 403 }) };
      return { user, refusal: null };
    },
  };
});
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn(), canGenerateInvite: vi.fn(async () => false) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    ...db.models,
    member: { create: vi.fn(), findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    server: { findUnique: vi.fn() },
  },
}));

import { redirect } from "next/navigation";
import { getAuthenticatedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import InvitePage from "@/site/pages/InvitePage";
import ServerChatPage from "@/site/pages/ServerChatPage";
import { NextRequest } from "next/server";
import { POST as JOIN } from "@/app/api/servers/join/route";

const langs: Lang[] = ["en", "sv"];
const at = new Date("2026-12-14T10:00:00Z");
const bob = { id: "u-bob", email: "bob@example.test", name: "Bob", termsVersion: TERMS_VERSION, termsAcceptedAt: at };
const crew = { id: "s1", name: "Crew", members: [], _count: { members: 3 } };
const join = async (lang: Lang, code = "abc123xyz9") => {
  const form = new FormData();
  form.set("lang", lang);
  form.set("code", code);
  const response = await JOIN(new NextRequest("http://localhost/api/servers/join", { method: "POST", body: form, headers: { origin: "http://localhost" } }));
  // The route answers 303 with the page to go to; the mock stands in for the browser following it
  const to = response.headers.get("location");
  if (to) redirect(to);
  return response;
};
const markup = (lang: Lang, node: ReactElement) => renderToStaticMarkup(<I18nProvider lang={lang}>{node}</I18nProvider>);

const banBob = (reason: string) =>
  db.bans.push({ id: "b1", serverId: "s1", userId: "u-bob", role: "GUEST", reason, bannedById: "u-alice", createdAt: at });

beforeEach(() => {
  vi.clearAllMocks();
  db.bans.length = 0;
  vi.mocked(getAuthenticatedUser).mockResolvedValue(bob as never);
  vi.mocked(prisma.server.findUnique).mockResolvedValue(crew as never);
  vi.mocked(prisma.member.findFirst).mockResolvedValue(null as never);
});

describe("the join button on the invite card", () => {
  it("admits a person who is not banned, as a guest", async () => {
    await join("en");
    expect(prisma.member.create).toHaveBeenCalledWith({ data: { userId: "u-bob", serverId: "s1", role: "GUEST" } });
    expect(redirect).toHaveBeenCalledWith("/en/servers/s1");
  });

  it("no longer admits a banned person: nobody is added, and they are sent to the page that says why", async () => {
    banBob("Spamming the invite link");
    await join("en");
    expect(prisma.member.create).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith("/en/invite/abc123xyz9");
  });

  it.each(langs)("tells the banned person why on the invite page, in %s", async (lang) => {
    banBob("Spamming the invite link");
    const t = dictionary[lang].moderation;
    const html = markup(lang, (await InvitePage({ lang, params: Promise.resolve({ code: "abc" }) })) as ReactElement);
    expect(html).toContain(t.bannedTitle);
    expect(html).toContain(t.bannedText("Crew"));
    expect(html).toContain(t.bannedReason);
    expect(html).toContain("Spamming the invite link");
    expect(html).not.toContain("<form");
  });

  it("is not a ban for a person who was only kicked: they join again", async () => {
    // A kick removes the membership and leaves no ban row
    await join("sv");
    expect(prisma.member.create).toHaveBeenCalledTimes(1);
    expect(redirect).toHaveBeenCalledWith("/servers/s1");
  });

  it("refuses only the banned account, in that server", async () => {
    banBob("Spam");
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ ...bob, id: "u-dmitri" } as never);
    await join("en");
    expect(prisma.member.create).toHaveBeenCalledWith({ data: { userId: "u-dmitri", serverId: "s1", role: "GUEST" } });

    // The same person is not banned from another server
    vi.mocked(getAuthenticatedUser).mockResolvedValue(bob as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ ...crew, id: "s2" } as never);
    await join("en", "xyz123xyz9");
    expect(prisma.member.create).toHaveBeenLastCalledWith({ data: { userId: "u-bob", serverId: "s2", role: "GUEST" } });
  });

  it("admits the person again once the ban is lifted", async () => {
    banBob("Spam");
    await join("en");
    expect(prisma.member.create).not.toHaveBeenCalled();

    db.bans.length = 0; // DELETE /api/servers/[id]/bans/[userId]
    await join("en");
    expect(prisma.member.create).toHaveBeenCalledTimes(1);
  });

  it("does not let an invite to a server the person is already in change anything", async () => {
    banBob("Left over");
    vi.mocked(prisma.member.findFirst).mockResolvedValue({ id: "m1" } as never);
    await join("en");
    expect(prisma.member.create).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith("/en/servers/s1");
  });
});

describe("the server's own page for a person who was removed", () => {
  beforeEach(() => {
    vi.mocked(getServerMember).mockResolvedValue(null);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "Crew" } as never);
  });

  it.each(langs)("tells a banned person they are banned and why, in %s", async (lang) => {
    banBob("Spamming the invite link");
    const t = dictionary[lang].moderation;
    const html = markup(lang, (await ServerChatPage({ lang, params: Promise.resolve({ id: "s1", channelId: "c1" }) })) as ReactElement);
    expect(html).toContain(t.bannedTitle);
    expect(html).toContain("Spamming the invite link");
    expect(html).not.toContain(dictionary[lang].server.noAccessTitle);
  });

  it("says plain no access to someone who was only kicked, with no word of a ban", async () => {
    const html = markup("en", (await ServerChatPage({ lang: "en", params: Promise.resolve({ id: "s1", channelId: "c1" }) })) as ReactElement);
    expect(html).toContain(dictionary.en.server.noAccessTitle);
    expect(html).not.toContain(dictionary.en.moderation.bannedTitle);
  });
});
