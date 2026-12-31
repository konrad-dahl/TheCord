// The pages of #1298 (the start page, sign-in, the missing and failed page, settings, the messages, the terms gate and the legal
// texts) read from their markup and from the compiled stylesheet: what each page is made of, in both languages, and the rules
// that keep them on the second-factor card's scale (8px fields and buttons, 16px cards).
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { bodyOf } from "./compiled-css";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { legalDoc } from "@/i18n/legal-e2ee";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const path = vi.hoisted(() => ({ current: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current, useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/auth/LoginButton", () => ({ default: () => <button type="button">login-button</button> }));
vi.mock("@/components/auth/RefusedSignIn", () => ({ default: () => null }));
vi.mock("@/components/beta/TesterSignIn", () => ({ default: () => null }));
vi.mock("@/components/beta/WaitlistForm", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => <footer data-footer="" /> }));

import ConditionalFooter from "@/components/ConditionalFooter";
import SignInCard from "@/components/auth/SignInCard";
import ErrorPage from "@/site/ErrorPage";
import Landing from "@/site/pages/Landing";
import LegalDocument from "@/site/pages/LegalDocument";

const langs: Lang[] = ["en", "sv"];

describe("the start page", () => {
  it.each(langs)("links the privacy policy in the paragraph about where it runs, in %s, and leaves no raw markup in it", (lang) => {
    const html = renderToStaticMarkup(
      <I18nProvider lang={lang}>
        <Landing lang={lang} signedIn={false} refused={false} />
      </I18nProvider>,
    );
    const where = /<p class="landing-where">(.*?)<\/p>/.exec(html)![1];
    expect(where).toMatch(/<a href="\/(en\/privacy|integritet)">/);
    expect(where).not.toContain("](");
  });

  it.each(langs)("says that messages and files are end-to-end encrypted while the service is, with a link to what that covers, in %s", (lang) => {
    const page = (encrypted: boolean) =>
      renderToStaticMarkup(
        <I18nProvider lang={lang}>
          <Landing lang={lang} signedIn={false} refused={false} encrypted={encrypted} />
        </I18nProvider>,
      );
    const hero = (html: string) => html.slice(0, html.indexOf('class="roles-card"'));
    expect(hero(page(true))).toMatch(/<a href="\/(en\/privacy|integritet)">end-to-end[ -](encrypted|krypterade)<\/a>/);
    expect(hero(page(false))).not.toMatch(/end-to-end/);
  });

  it("holds the table of roles in a card", () => {
    const html = renderToStaticMarkup(
      <I18nProvider lang="en">
        <Landing lang="en" signedIn={false} refused={false} />
      </I18nProvider>,
    );
    expect(html).toMatch(/class="roles-card"><table class="roles-table"/);
    expect(bodyOf(".roles-card", 1440)).toMatch(/border-radius:\s*var\(--radius-xl\)/);
  });
});

describe("the sign-in card", () => {
  it.each(langs)("has the mark, the heading, the line about the button, the button and the line about the terms, in %s", (lang) => {
    const html = renderToStaticMarkup(
      <SignInCard lang={lang}>
        <button type="button">go</button>
      </SignInCard>,
    );
    const t = dictionary[lang];
    expect(html).toContain(`<h1 class="state-title">${t.header.signIn}</h1>`);
    expect(html).toContain(t.landing.signInLead);
    expect(html).toMatch(/class="state-actions"><button type="button">go<\/button><\/div>/);
    expect(html).toMatch(/class="state-fine">[^<]*<a href="\/(en\/terms|villkor)">/);
  });
});

describe("the page of a failure", () => {
  it.each(langs)("says what happened and offers to try again and to go home, in %s", async (lang) => {
    const reset = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <I18nProvider lang={lang}>
          <ErrorPage error={new Error("x")} reset={reset} />
        </I18nProvider>,
      );
    });
    const t = dictionary[lang].errorPage;
    expect(host.querySelector("h1")?.textContent).toBe(t.title);
    expect(host.querySelector(".state-text")?.textContent).toBe(t.text);
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    const home = host.querySelector("a")!;
    expect(home.textContent).toBe(t.home);
    expect(home.getAttribute("href")).toBe(lang === "en" ? "/en" : "/");
    await act(async () => {
      host.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(reset).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
    host.remove();
  });

  it("is the same text in both languages, key for key", () => {
    expect(Object.keys(dictionary.sv.errorPage)).toEqual(Object.keys(dictionary.en.errorPage));
  });
});

describe("the footer", () => {
  it.each([
    ["/servers/abc", false],
    ["/en/servers/abc/def", false],
    ["/meddelanden", false],
    ["/en/messages", false],
    ["/en/messages/abc", false],
    ["/meddelanden/abc", false],
    ["/en/settings", true],
    ["/", true],
    ["/en/privacy", true],
  ])("on %s the footer shows: %s", (to, shows) => {
    path.current = to;
    const html = renderToStaticMarkup(<ConditionalFooter signedIn />);
    expect(html.includes("data-footer")).toBe(shows);
  });
});

describe("the legal texts as documents", () => {
  it.each(langs)("list every section of the privacy policy once, each linking to its heading, in %s", (lang) => {
    const doc = legalDoc(lang, "privacy", false);
    const html = renderToStaticMarkup(
      <I18nProvider lang={lang}>
        <LegalDocument lang={lang} doc={doc} />
      </I18nProvider>,
    );
    const links = [...html.matchAll(/<a href="#(legal-\d+)">/g)].map((m) => m[1]);
    expect(links).toEqual(doc.sections.map((_, i) => `legal-${i + 1}`));
    for (const id of links) expect(html).toContain(`<h2 id="${id}" class="doc-heading">`);
  });
});

describe("the stylesheet of the remaining pages", () => {
  it("gives the direct messages' page the rail, the column and the chat", () => {
    expect(bodyOf(".server-chat-page.direct-page", 1440)).toMatch(/grid-template-columns:\s*var\(--rail-w\) var\(--channels-w\) minmax\(0,\s*1fr\)/);
    expect(bodyOf(".server-chat-page", 1440)).toMatch(/--rail-w:\s*64px/);
  });

  it("draws every button with the 8px radius and an outline button that does not turn into a cream block when pointed at", () => {
    expect(bodyOf(".btn", 1440)).toMatch(/border-radius:\s*var\(--radius-md\)/);
    expect(bodyOf(".btn.btn-secondary:hover", 1440)).not.toMatch(/background:\s*var\(--color-text-primary\)/);
    expect(bodyOf(".btn.btn-secondary:hover", 1440)).toMatch(/background:\s*var\(--color-bg-tertiary\)/);
  });

  it("sets the sections of the settings page as cards and the list of them aside on a wide screen only", () => {
    expect(bodyOf(".settings-section", 1440)).toMatch(/border-radius:\s*var\(--radius-xl\)/);
    expect(bodyOf(".settings-layout", 1440)).toMatch(/grid-template-columns:\s*12\.5rem minmax\(0,\s*1fr\)/);
    expect(bodyOf(".settings-nav", 390)).toMatch(/display:\s*none/);
    expect(bodyOf(".doc-nav", 390)).toMatch(/display:\s*none/);
  });

  it("keeps the state card on the second-factor card's scale", () => {
    const card = bodyOf(".state-card", 1440);
    expect(card).toMatch(/border-radius:\s*var\(--radius-xl\)/);
    expect(card).toMatch(/background:\s*var\(--color-bg-secondary\)/);
    expect(bodyOf(".state-icon", 1440)).toMatch(/border-radius:\s*var\(--radius-md\)/);
  });
});
