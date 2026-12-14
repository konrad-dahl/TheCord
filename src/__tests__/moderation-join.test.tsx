// Joining through an invite link, and the page a banned person lands on. The invite page checks the ban list before it
// adds anyone: a banned account is refused with the reason in the page's language, a kicked one is not (a kick leaves no
// mark), and lifting the ban lets the person in again. The server's own page says the same to a banned person.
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
vi.mock("@/lib/auth", () => ({ getAuthenticatedUser: vi.fn(), redirectToSignIn: vi.fn() }));
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn(), canGenerateInvite: vi.fn(async () => false) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    ...db.models,
    member: { create: vi.fn(), findMany: vi.fn(async () => []) },
    server: { findUnique: vi.fn() },
  },
}));

import { redirect } from "next/navigation";
import { getAuthenticatedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import InvitePage from "@/site/pages/InvitePage";
import ServerChatPage from "@/site/pages/ServerChatPage";

const langs: Lang[] = ["en", "sv"];
const at = new Date("2026-12-14T10:00:00Z");
const bob = { id: "u-bob", email: "bob@example.test", name: "Bob", termsVersion: TERMS_VERSION, termsAcceptedAt: at };
const crew = { id: "s1", name: "Crew", members: [], _count: { members: 3 } };
const markup = (lang: Lang, node: ReactElement) => renderToStaticMarkup(<I18nProvider lang={lang}>{node}</I18nProvider>);

const banBob = (reason: string) =>
  db.bans.push({ id: "b1", serverId: "s1", userId: "u-bob", role: "GUEST", reason, bannedById: "u-alice", createdAt: at });

beforeEach(() => {
  vi.clearAllMocks();
  db.bans.length = 0;
  vi.mocked(getAuthenticatedUser).mockResolvedValue(bob as never);
  vi.mocked(prisma.server.findUnique).mockResolvedValue(crew as never);
});

describe("the invite link", () => {
  it("admits a person who is not banned, as a guest", async () => {
    await InvitePage({ lang: "en", params: Promise.resolve({ code: "abc" }) });
    expect(prisma.member.create).toHaveBeenCalledWith({ data: { userId: "u-bob", serverId: "s1", role: "GUEST" } });
    expect(redirect).toHaveBeenCalledWith("/en/servers/s1");
  });

  it("no longer admits a banned person: nobody is added", async () => {
    banBob("Spamming the invite link");
    const page = await InvitePage({ lang: "en", params: Promise.resolve({ code: "abc" }) });
    expect(prisma.member.create).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    expect(page).not.toBeNull();
  });

  it.each(langs)("tells the banned person why, in %s", async (lang) => {
    banBob("Spamming the invite link");
    const t = dictionary[lang].moderation;
    const html = markup(lang, (await InvitePage({ lang, params: Promise.resolve({ code: "abc" }) })) as ReactElement);
    expect(html).toContain(t.bannedTitle);
    expect(html).toContain(t.bannedText("Crew"));
    expect(html).toContain(t.bannedReason);
    expect(html).toContain("Spamming the invite link");
  });

  it("is not a ban for a person who was only kicked: they join again", async () => {
    // A kick removes the membership and leaves no ban row
    await InvitePage({ lang: "sv", params: Promise.resolve({ code: "abc" }) });
    expect(prisma.member.create).toHaveBeenCalledTimes(1);
    expect(redirect).toHaveBeenCalledWith("/servers/s1");
  });

  it("refuses only the banned account, in that server", async () => {
    banBob("Spam");
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ ...bob, id: "u-dmitri" } as never);
    await InvitePage({ lang: "en", params: Promise.resolve({ code: "abc" }) });
    expect(prisma.member.create).toHaveBeenCalledWith({ data: { userId: "u-dmitri", serverId: "s1", role: "GUEST" } });

    // The same person is not banned from another server
    vi.mocked(getAuthenticatedUser).mockResolvedValue(bob as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ ...crew, id: "s2" } as never);
    await InvitePage({ lang: "en", params: Promise.resolve({ code: "xyz" }) });
    expect(prisma.member.create).toHaveBeenLastCalledWith({ data: { userId: "u-bob", serverId: "s2", role: "GUEST" } });
  });

  it("admits the person again once the ban is lifted", async () => {
    banBob("Spam");
    await InvitePage({ lang: "en", params: Promise.resolve({ code: "abc" }) });
    expect(prisma.member.create).not.toHaveBeenCalled();

    db.bans.length = 0; // DELETE /api/servers/[id]/bans/[userId]
    await InvitePage({ lang: "en", params: Promise.resolve({ code: "abc" }) });
    expect(prisma.member.create).toHaveBeenCalledTimes(1);
  });

  it("does not let an invite to a server the person is already in change anything", async () => {
    banBob("Left over");
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ ...crew, members: [{ id: "m1" }] } as never);
    await InvitePage({ lang: "en", params: Promise.resolve({ code: "abc" }) });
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
