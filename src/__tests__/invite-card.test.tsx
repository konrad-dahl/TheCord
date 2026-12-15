// @vitest-environment node
// The invite page is a card, not a join. Loading it (what a link preview, a prefetch or a scanner that carries a session
// does) writes nothing; the person is added by the join route (POST /api/servers/join), which the card's button posts to.
import type { ReactElement } from "react";
import { Prisma } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { TERMS_VERSION } from "@/lib/terms";

vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));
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
vi.mock("@/lib/prisma", () => ({
  prisma: {
    member: { create: vi.fn(), createMany: vi.fn(), upsert: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
    ban: { findUnique: vi.fn(async () => null) },
    server: { findUnique: vi.fn() },
  },
}));

import { redirect } from "next/navigation";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import InvitePage from "@/site/pages/InvitePage";
import { NextRequest } from "next/server";
import { POST as JOIN } from "@/app/api/servers/join/route";

const langs: Lang[] = ["en", "sv"];
const at = new Date("2026-12-14T10:00:00Z");
const eve = { id: "u-eve", email: "eve@example.test", name: "Eve", termsVersion: TERMS_VERSION, termsAcceptedAt: at };
const hikers = { id: "s1", name: "Weekend Hikers", members: [], _count: { members: 7 } };
const markup = (lang: Lang, node: ReactElement) => renderToStaticMarkup(<I18nProvider lang={lang}>{node}</I18nProvider>);
const load = (lang: Lang, code = "abc123xyz9") => InvitePage({ lang, params: Promise.resolve({ code }) });
const press = async (lang: Lang, code = "abc123xyz9") => {
  const form = new FormData();
  form.set("lang", lang);
  form.set("code", code);
  const response = await JOIN(new NextRequest("http://localhost/api/servers/join", { method: "POST", body: form, headers: { origin: "http://localhost" } }));
  // The route answers 303 with the page to go to; the mock stands in for the browser following it
  const to = response.headers.get("location");
  if (to) redirect(to);
  return response;
};
const writes = () => [prisma.member.create, prisma.member.createMany, prisma.member.upsert, prisma.member.update];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAuthenticatedUser).mockResolvedValue(eve as never);
  vi.mocked(prisma.server.findUnique).mockResolvedValue(hikers as never);
  vi.mocked(prisma.member.findFirst).mockResolvedValue(null as never);
});

describe("loading the invite page (a GET)", () => {
  it.each(langs)("creates no Member row, and shows the server's name, its member count and a join button, in %s", async (lang) => {
    const t = dictionary[lang];
    const html = markup(lang, (await load(lang)) as ReactElement);
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    expect(html).toContain("Weekend Hikers");
    expect(html).toContain(t.servers.members(7));
    expect(html).toContain(t.invite.join);
    expect(html).toContain('type="submit"');
  });

  it("loads the same way every time: a preview that loads it twice still adds nobody", async () => {
    await load("en");
    await load("en");
    await load("sv");
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });

  it("still sends a person who is already a member straight into the server", async () => {
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ ...hikers, members: [{ id: "m1" }] } as never);
    await load("en");
    expect(redirect).toHaveBeenCalledWith("/en/servers/s1");
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });

  it("sends a signed-out visitor to sign-in, with the invite as the way back", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null);
    await load("sv");
    expect(redirectToSignIn).toHaveBeenCalledWith("/invite/abc123xyz9");
    expect(prisma.server.findUnique).not.toHaveBeenCalled();
  });

  it.each(langs)("shows the invalid-invite state for a code that is no server's, in %s", async (lang) => {
    vi.mocked(prisma.server.findUnique).mockResolvedValue(null as never);
    const html = markup(lang, (await load(lang, "nope")) as ReactElement);
    expect(html).toContain(dictionary[lang].invite.badTitle);
    expect(html).not.toContain("<form");
  });
});

describe("the join route (a POST)", () => {
  it("adds the person as a guest and opens the server", async () => {
    await press("en");
    expect(prisma.member.create).toHaveBeenCalledWith({ data: { userId: "u-eve", serverId: "s1", role: "GUEST" } });
    expect(redirect).toHaveBeenCalledWith("/en/servers/s1");
  });

  it("opens the server in Swedish for the Swedish card", async () => {
    await press("sv");
    expect(redirect).toHaveBeenCalledWith("/servers/s1");
  });

  it("lets the person in when an overlapping press has just added them (the unique index refuses the second insert)", async () => {
    vi.mocked(prisma.member.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "5" }),
    );
    await press("en");
    expect(prisma.member.create).toHaveBeenCalledTimes(1);
    expect(redirect).toHaveBeenCalledWith("/en/servers/s1");
  });

  it("does not hide any other database error", async () => {
    vi.mocked(prisma.member.create).mockRejectedValueOnce(new Error("connection lost"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await press("en")).status).toBe(500);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("adds nobody twice", async () => {
    vi.mocked(prisma.member.findFirst).mockResolvedValue({ id: "m1" } as never);
    await press("en");
    expect(prisma.member.create).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith("/en/servers/s1");
  });

  it("adds nobody for a signed-out request", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null);
    await press("en");
    // Back to the card, which sends a visitor who is not signed in to sign in
    expect(redirect).toHaveBeenCalledWith("/en/invite/abc123xyz9");
    expect(prisma.member.create).not.toHaveBeenCalled();
  });

  it("adds nobody who has not accepted the terms", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ ...eve, termsVersion: null, termsAcceptedAt: null } as never);
    expect((await press("en")).status).toBe(403);
    expect(prisma.member.create).not.toHaveBeenCalled();
  });

  it("adds nobody for a code that is no server's", async () => {
    vi.mocked(prisma.server.findUnique).mockResolvedValue(null as never);
    await press("en", "nope-nope");
    expect(prisma.member.create).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith("/en/invite/nope-nope");
  });

  it("adds nobody for a code that is not a code at all", async () => {
    await press("en", "a b");
    expect(prisma.server.findUnique).not.toHaveBeenCalled();
    expect(prisma.member.create).not.toHaveBeenCalled();
  });
});
