// The closed beta on the pages: the start page for a visitor (banner, newsletter sign-up, one small tester link and no other
// way into Clerk), the plain screen for a signed-in person who is not a tester, the header, and the form's own behaviour.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClerkMountedProvider } from "@/contexts/ClerkMountedContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = vi.hoisted(() => ({ state: { user: null, betaClosed: false } as { user: unknown; betaClosed: boolean; turnedAway?: unknown; suspended?: unknown }, clerkSession: false }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// Clerk's own components: the sign-in button wraps whatever it is given, the way the real one does
vi.mock("@clerk/nextjs", () => ({
  SignInButton: ({ children }: { children: ReactElement }) => <span data-clerk="sign-in">{children}</span>,
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("@konrad-dahl/clerk-kit/next/account", () => ({ AccountControl: () => <span data-account-control="">account</span> }));
vi.mock("@/components/auth/SignOutButton", () => ({ default: () => <button type="button">sign-out</button> }));
vi.mock("@/components/auth/LoginButton", () => ({ default: () => <button type="button">login-button</button> }));
vi.mock("@/components/HeaderNav", () => ({ default: () => null }));
vi.mock("@/components/HeaderProfile", () => ({ default: () => null }));
vi.mock("@/i18n/LangSwitch", () => ({ default: () => null }));
vi.mock("@/lib/auth", () => ({
  getSessionState: async () => session.state,
  isRefusedSignIn: async () => session.clerkSession && !session.state.user,
  getAuthenticatedUser: async () => session.state.user,
  redirectToSignIn: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/second-factor/store", () => ({ factorStatus: async () => ({ totp: true, passkeys: 0, backupCodesLeft: 10 }) }));
const barrier = vi.hoisted(() => ({ shown: null as unknown }));
vi.mock("@/site/pages/SecondFactorBarrier", () => ({ secondFactorBarrier: async () => barrier.shown }));
// The pages run on Clerk here: the demo login is a constant fixed when the module loads, and the tests run on it by default
vi.mock("@/lib/auth-mode", () => ({ isDemoAuth: false, DEMO_SIGNED_OUT: "signed-out" }));

import Header from "@/components/Header";
import WaitlistForm from "@/components/beta/WaitlistForm";
import AboutPage from "@/site/pages/AboutPage";
import BetaClosedScreen from "@/site/pages/BetaClosedScreen";
import HomePage from "@/site/pages/HomePage";
import Landing from "@/site/pages/Landing";
import InvitePage from "@/site/pages/InvitePage";
import OwnDataScreen from "@/site/pages/OwnDataScreen";
import SettingsPage from "@/site/pages/SettingsPage";
import { pathTo } from "@/site/routes";

const langs: Lang[] = ["sv", "en"];
const markup = (lang: Lang, node: ReactElement) => renderToStaticMarkup(<I18nProvider lang={lang}>{node}</I18nProvider>);
const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

beforeEach(() => {
  session.state = { user: null, betaClosed: false };
  session.clerkSession = false;
  barrier.shown = null;
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("BETA_CLOSED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("the banner text", () => {
  it("is the one the card gives, in both languages", () => {
    expect(dictionary.en.landing.beta.banner).toBe("In development, account creation restricted");
    expect(dictionary.sv.landing.beta.banner).toBe("Under utveckling, kontoskapande är begränsat");
  });
});

describe("the start page for a visitor while the beta is closed", () => {
  it.each(langs)("shows the banner, one email field, one consent line and a call to action in %s, and one small tester link", async (lang) => {
    const t = dictionary[lang].landing.beta;
    const html = markup(lang, await HomePage({ lang }));
    expect(html).toContain(t.banner);
    expect(html).toContain(t.title);
    expect(html).toContain(t.submit);
    expect(count(html, /type="email"/g)).toBe(1);
    expect(count(html, /type="checkbox"/g)).toBe(1);
    expect(html).toContain(t.consent.split(" [")[0]);
    expect(count(html, new RegExp(t.testerSignIn, "g"))).toBe(1);
    // A visitor's page has no Clerk, so the small link leads to the sign-in page, which has it
    expect(html).toContain(`<a href="${pathTo(lang, "signIn")}" class="tester-signin">`);
    expect(html).not.toContain("data-clerk");
  });

  it.each(langs)("draws the tester link as Clerk's sign-in button where Clerk is mounted, in %s", async (lang) => {
    const html = markup(lang, <ClerkMountedProvider value>{await HomePage({ lang })}</ClerkMountedProvider>);
    expect(count(html, /data-clerk="sign-in"/g)).toBe(1);
    expect(html).not.toContain(pathTo(lang, "signIn"));
  });

  it.each(langs)("shows no other sign-in or sign-up button in %s", async (lang) => {
    const html = markup(lang, await HomePage({ lang }));
    expect(html).not.toContain("login-button");
    expect(html).not.toContain(dictionary[lang].landing.google);
    expect(html).not.toContain(dictionary[lang].landing.openDemo);
    expect(count(html, /class="tester-signin"/g)).toBe(1);
  });

  it("hides the header's sign-in while the beta is closed, and shows it when the beta is open", () => {
    expect(markup("en", <Header lang="en" user={null} clerk />)).not.toContain("data-account-control");
    expect(markup("en", <Header lang="en" user={null} />)).not.toContain("account-button");
    vi.stubEnv("BETA_CLOSED", "false");
    expect(markup("en", <Header lang="en" user={null} clerk />)).toContain("data-account-control");
  });

  it.each(langs)("gives a visitor's header a plain link to the sign-in page where Clerk is not mounted, in %s", (lang) => {
    vi.stubEnv("BETA_CLOSED", "false");
    const html = markup(lang, <Header lang={lang} user={null} />);
    expect(html).not.toContain("data-account-control");
    expect(html).toContain(`<a class="account-button" href="${pathTo(lang, "signIn")}">${dictionary[lang].header.signIn}</a>`);
  });

  it("keeps the header's account menu for a tester who is signed in", () => {
    expect(markup("en", <Header lang="en" user={{ id: "u", email: "a@b.se" } as never} />)).toContain("data-account-control");
  });

  it("is the start page as it was when the beta is open: the sign-in button, no banner and no form", async () => {
    vi.stubEnv("BETA_CLOSED", "");
    const html = markup("en", await HomePage({ lang: "en" }));
    expect(html).toContain("login-button");
    expect(html).not.toContain(dictionary.en.landing.beta.banner);
    expect(html).not.toContain('type="email"');
  });

  it("is shown as it was in demo mode in development, where the demo login is the exemption", async () => {
    vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "demo");
    vi.stubEnv("NODE_ENV", "development");
    const html = markup("en", await HomePage({ lang: "en" }));
    expect(html).toContain("login-button");
    expect(html).not.toContain(dictionary.en.landing.beta.banner);
  });
});

describe("the plain screen for a signed-in person who is not a tester", () => {
  beforeEach(() => {
    session.state = { user: null, betaClosed: true };
    session.clerkSession = true;
  });

  it.each(langs)("holds the banner, the explanation, a sign-out button and the newsletter form in %s, and no part of the page", async (lang) => {
    const t = dictionary[lang].landing.beta;
    const html = markup(lang, await HomePage({ lang }));
    expect(html).toContain(t.banner);
    expect(html).toContain(t.closedTitle);
    expect(html).toContain("sign-out");
    expect(count(html, /type="email"/g)).toBe(1);
    expect(html).not.toContain(dictionary[lang].landing.title);
    expect(html).not.toContain(dictionary[lang].landing.refused);
    expect(html).not.toContain("tester-signin");
  });

  it("is what the about page and an invite link show too", async () => {
    for (const page of [await AboutPage({ lang: "en" }), await InvitePage({ lang: "en" })]) {
      const html = markup("en", page);
      expect(html).toContain(dictionary.en.landing.beta.closedTitle);
      expect(html).toContain("sign-out");
    }
  });

  it("is the same component the pages render", () => {
    expect(markup("sv", <BetaClosedScreen lang="sv" />)).toContain(dictionary.sv.landing.beta.closedText);
  });
});

describe("a tester who was taken off the list and has an account", () => {
  const account = { id: "u1", email: "anna@example.test" };
  beforeEach(() => {
    session.state = { user: null, betaClosed: true, turnedAway: account };
    session.clerkSession = true;
  });

  it.each(langs)("is shown the way to their data on the start, about and invite pages in %s, and a stranger is not", async (lang) => {
    const t = dictionary[lang].landing.beta;
    for (const page of [await HomePage({ lang }), await AboutPage({ lang }), await InvitePage({ lang })]) {
      const html = markup(lang, page);
      expect(html).toContain(t.closedDataLink);
      expect(html).toContain(`href="${pathTo(lang, "settings")}"`);
    }
    session.state = { user: null, betaClosed: true };
    expect(markup(lang, await HomePage({ lang }))).not.toContain(t.closedDataLink);
  });

  it.each(langs)("gets the export and both deletions on the settings address in %s, and no other setting", async (lang) => {
    const page = (await SettingsPage({ lang })) as ReactElement<Parameters<typeof OwnDataScreen>[0]>;
    expect(page.type).toBe(OwnDataScreen);
    const html = markup(lang, await OwnDataScreen(page.props));
    const t = dictionary[lang].settings;
    for (const text of [t.offListLead, t.exportButton, t.deleteDataButton, t.deleteButton]) expect(html).toContain(text);
    expect(html).toContain("sign-out");
    expect(html).not.toContain(t.profileTitle);
  });

  it("is asked for the second factor there first", async () => {
    barrier.shown = <p>second factor</p>;
    expect(markup("en", (await SettingsPage({ lang: "en" })) as ReactElement)).toBe("<p>second factor</p>");
  });
});

describe("a person whose account is suspended", () => {
  const account = { id: "u1", email: "anna@example.test", suspendedAt: new Date("2026-12-31T17:00:00Z"), suspendedUntil: new Date("2027-01-07T17:00:00Z"), suspensionReason: "Spam <b>to 14 people</b>" };
  beforeEach(() => {
    vi.stubEnv("BETA_CLOSED", "");
    session.state = { user: null, betaClosed: false, suspended: account, turnedAway: account };
    session.clerkSession = true;
  });

  it.each(langs)("reads that it is, until when, why and where to object, on the start, about and invite pages in %s", async (lang) => {
    const t = dictionary[lang].suspension;
    for (const page of [await HomePage({ lang }), await AboutPage({ lang }), await InvitePage({ lang })]) {
      const html = markup(lang, page);
      expect(html).toContain(t.title);
      expect(html).toContain("Spam &lt;b&gt;to 14 people&lt;/b&gt;");
      expect(html).toContain(lang === "en" ? "7 January 2027" : "7 januari 2027");
      expect(html).toContain("18:00");
      expect(html).toContain('href="mailto:contact@konradsystems.se"');
      expect(html).toContain(`href="${pathTo(lang, "settings")}"`);
      expect(html).toContain("sign-out");
      expect(html).not.toContain(dictionary[lang].landing.refused);
    }
  });

  it("reads that one with no end lasts until it is lifted", async () => {
    session.state = { user: null, betaClosed: false, suspended: { ...account, suspendedUntil: null } };
    expect(markup("en", await HomePage({ lang: "en" }))).toContain("until we lift it");
  });

  it.each(langs)("gets the reason, the export and both deletions on the settings address in %s, after the second factor, and no other setting", async (lang) => {
    const page = (await SettingsPage({ lang })) as ReactElement<Parameters<typeof OwnDataScreen>[0]>;
    expect(page.type).toBe(OwnDataScreen);
    const html = markup(lang, await OwnDataScreen(page.props));
    const t = dictionary[lang].settings;
    for (const text of [dictionary[lang].suspension.title, "Spam", t.exportButton, t.deleteDataButton, t.deleteButton]) expect(html).toContain(text);
    expect(html).not.toContain(t.offListLead);
    expect(html).not.toContain(t.profileTitle);
    barrier.shown = <p>second factor</p>;
    expect(markup(lang, (await SettingsPage({ lang })) as ReactElement)).toBe("<p>second factor</p>");
  });
});

describe("a person Clerk signed in and the app could not connect, with the beta open", () => {
  it("still gets the refused-sign-in message, not the beta screen", async () => {
    vi.stubEnv("BETA_CLOSED", "");
    session.clerkSession = true;
    const html = markup("en", await HomePage({ lang: "en" }));
    expect(html).toContain(dictionary.en.landing.refused);
    expect(html).not.toContain(dictionary.en.landing.beta.banner);
  });
});

describe("the sign-up form", () => {
  let container: HTMLDivElement;
  let root: Root;
  const fetchMock = vi.fn();

  const mount = async (lang: Lang = "en") => {
    await act(async () => root.render(<I18nProvider lang={lang}><WaitlistForm /></I18nProvider>));
  };
  const type = async (selector: string, value: string) => {
    const input = container.querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const tick = async (selector: string) => {
    await act(async () => container.querySelector<HTMLInputElement>(selector)!.click());
  };
  const submit = async () => {
    await act(async () => {
      container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("hides its trap field from people: out of the tab order, out of the accessibility tree", async () => {
    await mount();
    const trap = container.querySelector<HTMLInputElement>('input[name="website"]')!;
    expect(trap.tabIndex).toBe(-1);
    expect(trap.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(trap.autocomplete).toBe("off");
  });

  it("asks for the consent before it sends anything", async () => {
    await mount();
    await type('input[name="email"]', "anna@example.se");
    await submit();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain(dictionary.en.landing.beta.needConsent);
  });

  it("posts the address, the language of the page, the consent and the trap, and then says thank you", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    await mount("sv");
    await type('input[name="email"]', "Anna@Example.se");
    await tick('input[type="checkbox"]');
    await submit();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/waitlist");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ email: "Anna@Example.se", lang: "sv", consent: true, website: "" });
    expect(container.textContent).toContain(dictionary.sv.landing.beta.done);
    expect(container.querySelector("form")).toBeNull();
  });

  it("says so when the address is refused, and when the sign-up did not go through", async () => {
    await mount();
    await type('input[name="email"]', "anna");
    await tick('input[type="checkbox"]');
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400 });
    await submit();
    expect(container.textContent).toContain(dictionary.en.landing.beta.invalid);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429 });
    await submit();
    expect(container.textContent).toContain(dictionary.en.landing.beta.failed);
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await submit();
    expect(container.textContent).toContain(dictionary.en.landing.beta.failed);
  });
});

describe("Landing", () => {
  it("shows the page as before to a signed-in tester, whatever the switch says", () => {
    const html = markup("en", <Landing lang="en" signedIn refused={false} closed />);
    expect(html).toContain(dictionary.en.landing.continue);
    expect(html).not.toContain(dictionary.en.landing.beta.banner);
  });
});
