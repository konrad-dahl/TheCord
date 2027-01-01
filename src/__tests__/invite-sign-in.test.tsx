// Most people meet TheCord through an invite: the page has to say what it is, and that somebody without an account can make one.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import InviteSignIn from "@/components/invite/InviteSignIn";
import { I18nProvider } from "@/i18n/I18nProvider";

vi.mock("@/contexts/ClerkMountedContext", () => ({ useClerkMounted: () => false }));
// The tests run on the demo login, which has a button of its own; this is the page a real visitor gets
vi.mock("@/lib/auth-mode", async (original) => ({ ...(await original<typeof import("@/lib/auth-mode")>()), isDemoAuth: false }));

describe("an invite opened by somebody who is not signed in", () => {
  it.each([
    ["en", "An invite to a group on TheCord", "end-to-end encrypted group chat", "Sign in or create an account"],
    ["sv", "En inbjudan till en grupp på TheCord", "end-to-end-krypterad gruppchatt", "Logga in eller skapa konto"],
  ] as const)("has a heading, what TheCord is and the way to an account (%s)", (lang, title, what, button) => {
    const html = renderToStaticMarkup(
      <I18nProvider lang={lang}>
        <InviteSignIn />
      </I18nProvider>,
    );
    expect(html).toMatch(new RegExp(`<h1[^>]*>${title}</h1>`));
    expect(html).toContain(what);
    expect(html).toMatch(new RegExp(`<button[^>]*>${button}</button>`));
  });
});
