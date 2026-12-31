// The acceptance screen and the pages it stands in for: what it shows, what the form posts, what happens after, and
// that the four app pages show it (and read no data) for a person who has not accepted.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { TERMS_VERSION } from "@/lib/terms";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// Sign-out reaches Clerk; its own behaviour is Clerk's.
vi.mock("@/components/auth/SignOutButton", () => ({
  default: () => <button type="button">sign-out</button>,
}));
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  // The pages read the session through getSessionState, which adds the closed beta's verdict (src/lib/beta.ts); the beta is open here
  const getSessionState = async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), betaClosed: false });
  return { getAuthenticatedUser, getSessionState, redirectToSignIn: vi.fn() };
});
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    member: { findMany: vi.fn(), create: vi.fn() },
    server: { findUnique: vi.fn() },
    invite: { updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    ban: { findUnique: vi.fn(async () => null) },
    joinRequest: { groupBy: vi.fn(async () => []) },
  },
}));

import { getAuthenticatedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import TermsAcceptance from "@/components/auth/TermsAcceptance";
import TermsGate from "@/site/pages/TermsGate";
import ServersPage from "@/site/pages/ServersPage";
import SettingsPage from "@/site/pages/SettingsPage";
import InvitePage from "@/site/pages/InvitePage";
import InviteRedeem from "@/components/invite/InviteRedeem";
import InviteSignIn from "@/components/invite/InviteSignIn";
import ServerChatPage from "@/site/pages/ServerChatPage";

const langs: Lang[] = ["en", "sv"];
const markup = (lang: Lang, node: ReactElement) =>
  renderToStaticMarkup(<I18nProvider lang={lang}>{node}</I18nProvider>);

describe("the acceptance screen", () => {
  it.each(langs)("shows the title, the two ticks, the accept button, the sign-out and the data tools in %s", (lang) => {
    const t = dictionary[lang].termsGate;
    const html = markup(lang, <TermsGate lang={lang} acceptedVersion={null} />);
    expect(html).toContain(t.title);
    expect(html).toContain(t.lead);
    expect(html).toContain(t.version(TERMS_VERSION));
    expect(html).toContain(t.age);
    expect(html).toContain(t.accept);
    expect(html).toContain("sign-out");
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    // The two data tools: export and delete.
    expect(html).toContain(dictionary[lang].settings.exportButton);
    expect(html).toContain(dictionary[lang].settings.deleteButton);
  });

  it.each(langs)("links the terms and the privacy policy of the language, each in a new tab, in %s", (lang) => {
    const html = markup(lang, <TermsGate lang={lang} acceptedVersion={null} />);
    const terms = lang === "en" ? "/en/terms" : "/villkor";
    const privacy = lang === "en" ? "/en/privacy" : "/integritet";
    expect(html).toContain(`href="${terms}" target="_blank" rel="noopener"`);
    expect(html).toContain(`href="${privacy}" target="_blank" rel="noopener"`);
  });

  it.each(langs)("says the terms have changed to a person who accepted an older version, in %s", (lang) => {
    const t = dictionary[lang].termsGate;
    const html = markup(lang, <TermsGate lang={lang} acceptedVersion="2026-12-01" />);
    expect(html).toContain(t.changed("2026-12-01").replace(/&/g, "&amp;"));
    expect(html).not.toContain(t.lead);
  });

  it("has the same strings in Swedish and English", () => {
    expect(Object.keys(dictionary.sv.termsGate)).toEqual(Object.keys(dictionary.en.termsGate));
    for (const key of Object.keys(dictionary.en.termsGate) as (keyof typeof dictionary.en.termsGate)[]) {
      expect(typeof dictionary.sv.termsGate[key]).toBe(typeof dictionary.en.termsGate[key]);
    }
  });
});

describe("the acceptance form", () => {
  let container: HTMLDivElement;
  let root: Root;
  const fetchMock = vi.fn();

  const render = async (lang: Lang = "en") => {
    await act(async () => {
      root.render(
        <I18nProvider lang={lang}>
          <TermsAcceptance version={TERMS_VERSION} />
        </I18nProvider>,
      );
    });
  };
  const boxes = () => Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  const submitButton = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const tick = async (box: HTMLInputElement) => {
    await act(async () => {
      box.click();
    });
  };
  const submit = async () => {
    await act(async () => {
      submitButton().click();
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("keeps the accept button off until both boxes are ticked", async () => {
    await render();
    expect(submitButton().disabled).toBe(true);
    await tick(boxes()[0]);
    expect(submitButton().disabled).toBe(true);
    await tick(boxes()[1]);
    expect(submitButton().disabled).toBe(false);
    await tick(boxes()[0]);
    expect(submitButton().disabled).toBe(true);
  });

  it("posts the version and both ticks, then asks the server to render the page again", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    await render();
    await tick(boxes()[0]);
    await tick(boxes()[1]);
    await submit();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/user/terms");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ version: TERMS_VERSION, terms: true, age: true });
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("shows an error and stays when the server refuses", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await render();
    await tick(boxes()[0]);
    await tick(boxes()[1]);
    await submit();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(dictionary.en.termsGate.failed);
    expect(router.refresh).not.toHaveBeenCalled();
    expect(submitButton().disabled).toBe(false);
  });

  it("says the terms changed and reloads the page on a 409", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409 });
    await render("sv");
    await tick(boxes()[0]);
    await tick(boxes()[1]);
    await submit();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(dictionary.sv.termsGate.stale);
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not post without both ticks", async () => {
    await render();
    await tick(boxes()[0]);
    await act(async () => {
      container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the pages behind sign-in", () => {
  const unaccepted = { id: "u1", email: "a@example.test", name: "A", termsVersion: null };
  const older = { ...unaccepted, termsVersion: "2026-12-01" };
  const gateOf = (tree: unknown) => tree as { type: unknown; props: { lang: Lang; acceptedVersion: string | null } };

  beforeEach(() => vi.clearAllMocks());

  const pages: [string, (lang: Lang) => Promise<unknown>][] = [
    ["/servers", (lang) => ServersPage({ lang })],
    ["/settings", (lang) => SettingsPage({ lang })],
    ["/invite", (lang) => InvitePage({ lang })],
    [
      "/servers/<id>/<channel>",
      (lang) => ServerChatPage({ lang, params: Promise.resolve({ id: "s1", channelId: "c1" }) }),
    ],
  ];

  it.each(pages)("%s shows the acceptance screen to a person who has not accepted", async (_name, render) => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(unaccepted as never);
    for (const lang of langs) {
      const tree = gateOf(await render(lang));
      expect(tree.type).toBe(TermsGate);
      expect(tree.props).toEqual({ lang, acceptedVersion: null });
    }
  });

  it.each(pages)("%s shows it to a person on an older version, with that version", async (_name, render) => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(older as never);
    const tree = gateOf(await render("en"));
    expect(tree.type).toBe(TermsGate);
    expect(tree.props.acceptedVersion).toBe("2026-12-01");
  });

  it.each(pages)("%s reads no data and joins nobody before the person has accepted", async (_name, render) => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(unaccepted as never);
    await render("en");
    expect(getServerMember).not.toHaveBeenCalled();
    expect(prisma.member.findMany).not.toHaveBeenCalled();
    expect(prisma.member.create).not.toHaveBeenCalled();
    expect(prisma.server.findUnique).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("an invite shows its card once they have accepted, and adds nobody until the button is pressed", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue({ ...unaccepted, termsVersion: TERMS_VERSION } as never);
    const page = (await InvitePage({ lang: "en" })) as { type: unknown };
    expect(page.type).toBe(InviteRedeem);
    expect(prisma.member.create).not.toHaveBeenCalled();
    expect(prisma.invite.updateMany).not.toHaveBeenCalled();
  });

  it("an invite offers the sign-in to a visitor who is not signed in", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null as never);
    const page = (await InvitePage({ lang: "en" })) as { type: unknown };
    expect(page.type).toBe(InviteSignIn);
  });
});
