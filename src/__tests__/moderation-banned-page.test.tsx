// @vitest-environment node
// The server's own page for a person who was banned from it: it says they are banned and why, in the page's language, and a
// person who was only kicked reads plain "no access" with no word of a ban (a kick leaves no mark). The invite page's own
// answer for a banned person is in invites.test.ts and invite-redeem-ui.test.tsx.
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

import { getAuthenticatedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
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
  vi.mocked(prisma.member.findFirst).mockResolvedValue(null as never);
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
