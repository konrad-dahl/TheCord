// The sign-in page, where a visitor's Sign in button leads, and the button itself with and without Clerk's provider.
import type { ReactElement, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClerkMountedProvider } from "@/contexts/ClerkMountedContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ user: null as unknown, refused: false, isLoaded: true, openSignIn: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@clerk/nextjs", () => ({
  SignInButton: ({ children }: { children: ReactElement }) => <span data-clerk="sign-in">{children}</span>,
  useAuth: () => ({ isLoaded: state.isLoaded }),
  useClerk: () => ({ openSignIn: state.openSignIn }),
}));
vi.mock("@/lib/auth", () => ({
  getSessionState: async () => ({ user: state.user, betaClosed: false }),
  isRefusedSignIn: async () => state.refused,
}));
vi.mock("@/lib/auth-mode", () => ({ isDemoAuth: false, DEMO_SIGNED_OUT: "signed-out" }));

import LoginButton from "@/components/auth/LoginButton";
import SignInStart from "@/components/auth/SignInStart";
import SignInPage from "@/site/pages/SignInPage";

const langs: Lang[] = ["sv", "en"];
const wrap = (lang: Lang, node: ReactNode, mounted: boolean) => (
  <I18nProvider lang={lang}>
    <ClerkMountedProvider value={mounted}>{node}</ClerkMountedProvider>
  </I18nProvider>
);

beforeEach(() => {
  state.user = null;
  state.refused = false;
  state.isLoaded = true;
  state.openSignIn.mockReset();
});

describe("the sign-in button", () => {
  it.each(langs)("is a plain link to the sign-in page where Clerk is not mounted, in %s", (lang) => {
    const html = renderToStaticMarkup(wrap(lang, <LoginButton />, false));
    expect(html).toContain(`<a href="${pathTo(lang, "signIn")}" class="btn btn-signin">`);
    expect(html).toContain(dictionary[lang].landing.google);
    expect(html).not.toContain("data-clerk");
  });

  it.each(langs)("is Clerk's sign-in button where it is mounted, in %s", (lang) => {
    const html = renderToStaticMarkup(wrap(lang, <LoginButton />, true));
    expect(html).toContain('data-clerk="sign-in"');
    expect(html).not.toContain("<a ");
  });

  it("is a link when no frame says anything, so a component outside the frame never reaches for Clerk", () => {
    const html = renderToStaticMarkup(
      <I18nProvider lang="en">
        <LoginButton />
      </I18nProvider>,
    );
    expect(html).toContain("<a ");
  });
});

describe("the sign-in page", () => {
  it.each(langs)("shows the sign-in button and the consent line to a visitor, in %s", async (lang) => {
    const html = renderToStaticMarkup(wrap(lang, await SignInPage({ lang }), true));
    expect(html).toContain(`<h1 class="state-title">${dictionary[lang].header.signIn}</h1>`);
    expect(html).toContain('data-clerk="sign-in"');
    expect(html).toContain(dictionary[lang].landing.consent.split(" [")[0]);
  });

  it.each(langs)("sends a signed-in person to the server list in %s", async (lang) => {
    state.user = { id: "u" };
    await expect(SignInPage({ lang })).rejects.toThrow(`redirect:${pathTo(lang, "servers")}`);
  });

  it.each(langs)("sends a Clerk session the app refused to the start page in %s, which says so", async (lang) => {
    state.refused = true;
    await expect(SignInPage({ lang })).rejects.toThrow(`redirect:${pathTo(lang, "home")}`);
  });
});

describe("opening Clerk's sign-in box", () => {
  const mount = async (lang: Lang) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(wrap(lang, <SignInStart />, true)));
    return async () => {
      await act(async () => root.unmount());
      container.remove();
    };
  };

  it.each(langs)("opens by itself once Clerk has loaded, once, and returns to the server list in %s", async (lang) => {
    const unmount = await mount(lang);
    expect(state.openSignIn).toHaveBeenCalledTimes(1);
    expect(state.openSignIn).toHaveBeenCalledWith({ forceRedirectUrl: pathTo(lang, "servers") });
    await unmount();
  });

  it("waits while Clerk has not loaded", async () => {
    state.isLoaded = false;
    const unmount = await mount("en");
    expect(state.openSignIn).not.toHaveBeenCalled();
    await unmount();
  });
});
