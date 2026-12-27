// The public page that says how the chat's code is checked, its two languages, the line read from GitHub in the visitor's own
// browser, the link in the chat's strip and in the footer, and the policy that lets this one page (and no other) reach GitHub's API.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BuildInfo from "@/components/chat/BuildInfo";
import Footer from "@/components/Footer";
import OutsideCheckLine, { OUTSIDE_RUNS_PAGE } from "@/components/OutsideCheckLine";
import { I18nProvider } from "@/i18n/I18nProvider";
import { codeCheckText } from "@/i18n/build-check";
import { README_BUILD_KEY } from "@/lib/build-key";
import { setBuildPinFrom } from "@/lib/build-pin";
import { readCodeCheckFacts, keyFingerprint } from "@/lib/code-check-facts";
import { pageCsp } from "@/lib/csp";
import CodeCheckPage from "@/site/pages/CodeCheckPage";
import { pathTo, routes, pages, matchRoute } from "@/site/routes";
import { pageMetadata } from "@/site/seo";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "code-check-"));
  writeFileSync(path.join(dir, "build-manifest.json"), JSON.stringify({ app: "thecord", commit: "c".repeat(40), files: {}, sequence: 1_700_000_000, version: 1 }));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubEnv("BUILD_MANIFEST_DIR", dir);
  vi.stubEnv("E2EE_ENABLED", "true");
  vi.stubEnv("CHAT_ORIGIN", "https://chat.thecord.konradsystems.se");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const stateOk = { status: "ok", checkedAt: 1, commit: "c".repeat(40), sequence: 1_700_000_000 } as const;

describe("the facts", () => {
  it("reads the address, the commit, the build and its fingerprints from the manifest this server holds", async () => {
    const facts = await readCodeCheckFacts(process.env, stateOk);
    expect(facts).toMatchObject({ address: "https://chat.thecord.konradsystems.se", commit: "c".repeat(40), sequence: 1_700_000_000, builtAt: "2023-11-14T22:13:20Z", look: "ok" });
    expect(facts.buildFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(facts.keyFingerprint).toBe(keyFingerprint(README_BUILD_KEY));
  });

  it("has no build to show when the server holds no manifest", async () => {
    rmSync(path.join(dir, "build-manifest.json"));
    const facts = await readCodeCheckFacts(process.env, { status: "off", checkedAt: 1 });
    expect(facts).toMatchObject({ commit: null, sequence: null, buildFingerprint: null, look: "off" });
  });
});

describe("the page", () => {
  const render = async (lang: "en" | "sv") =>
    renderToStaticMarkup(
      <I18nProvider lang={lang}>
        {await CodeCheckPage({ lang })}
      </I18nProvider>,
    );

  it("names the address, the commit, the build and both fingerprints, in each language", async () => {
    for (const lang of ["en", "sv"] as const) {
      const html = (await render(lang)).replaceAll("&#x27;", "'");
      const t = codeCheckText[lang];
      expect(html).toContain(t.title);
      for (const value of ["https://chat.thecord.konradsystems.se", "c".repeat(40), "1700000000", keyFingerprint(README_BUILD_KEY)]) expect(html, `${lang} ${value}`).toContain(value);
      expect(html).toContain("data-code-check-fingerprint");
      expect(html).toContain("2023-11-14 22:13 UTC");
      expect(html).toContain(t.facts.writtenByServer);
    }
  });

  it("says how anyone checks it, with the command, and links to the key, the guide and the outside checks", async () => {
    for (const lang of ["en", "sv"] as const) {
      const html = await render(lang);
      expect(html).toContain("node scripts/verify-manifest.mjs --origin https://chat.thecord.konradsystems.se --key");
      for (const href of ["https://github.com/konrad-dahl/TheCord#the-chat-origin-and-the-signed-build", "https://github.com/konrad-dahl/TheCord/blob/main/docs/build-verification.md", OUTSIDE_RUNS_PAGE]) expect(html).toContain(href);
    }
  });

  it("says what the check cannot do: a server under full control can switch off its own stop and serve one person altered code between two checks", () => {
    const en = codeCheckText.en.sections.at(-1)!.paragraphs.join(" ");
    expect(en).toContain("switch off the server's own stop");
    expect(en).toContain("altered code");
    expect(en).toContain("between two checks");
    const sv = codeCheckText.sv.sections.at(-1)!.paragraphs.join(" ");
    expect(sv).toContain("stänga av serverns egen stoppfunktion");
    expect(sv).toContain("ändrad kod");
    expect(sv).toContain("mellan två kontroller");
  });

  it("lists among the limits that the server can have the saved version deleted, in both languages", () => {
    const en = codeCheckText.en.sections.at(-1)!.paragraphs.join(" ");
    expect(en).toContain("delete what the chat saved");
    expect(en).toContain("counts as your first");
    const sv = codeCheckText.sv.sections.at(-1)!.paragraphs.join(" ");
    expect(sv).toContain("radera det chatten har sparat");
    expect(sv).toContain("räknas då som ditt första");
  });

  it("has the same sections in both languages, each with text", () => {
    expect(codeCheckText.en.sections.length).toBe(codeCheckText.sv.sections.length);
    for (const lang of ["en", "sv"] as const) {
      for (const section of codeCheckText[lang].sections) expect(section.paragraphs.every((p) => p.length > 40)).toBe(true);
    }
  });

  it("is a public page in both languages, listed in the sitemap, with its own metadata", () => {
    expect(routes.en.codeCheck).toBe("/en/code-check");
    expect(routes.sv.codeCheck).toBe("/kodkontroll");
    expect(pages.some((p) => p.en === "/en/code-check" && p.sv === "/kodkontroll")).toBe(true);
    expect(matchRoute("sv", "/kodkontroll")?.key).toBe("codeCheck");
    expect(pageMetadata("sv", "codeCheck", { title: "x", description: "y" }).alternates?.canonical).toBe("/kodkontroll");
  });

  it("is linked from the footer in both languages", () => {
    for (const lang of ["en", "sv"] as const) {
      const html = renderToStaticMarkup(
        <I18nProvider lang={lang}>
          <Footer signedIn={false} />
        </I18nProvider>,
      );
      expect(html).toContain(`href="${pathTo(lang, "codeCheck")}"`);
      expect(html.replaceAll("&#x27;", "'")).toContain(codeCheckText[lang].footerLink);
    }
  });
});

describe("the policy", () => {
  it("lets only this page's fetch reach GitHub's API", () => {
    const base = { nonce: "n", publishableKey: undefined };
    expect(pageCsp(base)).not.toContain("api.github.com");
    expect(pageCsp({ ...base, connectExtra: ["https://api.github.com"] })).toMatch(/connect-src [^;]*https:\/\/api\.github\.com/);
  });
});

describe("the line read from GitHub", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  const show = async (lang: "en" | "sv") => {
    await act(async () => {
      root.render(
        <I18nProvider lang={lang}>
          <OutsideCheckLine />
        </I18nProvider>,
      );
    });
  };
  const answer = (body: unknown, ok = true) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => body }));

  it("shows the time and a pass for a successful run, read from the workflow's runs on GitHub", async () => {
    const started = new Date(Date.now() - 7 * 60_000).toISOString();
    answer({ workflow_runs: [{ run_started_at: started, conclusion: "success", html_url: "https://github.com/konrad-dahl/TheCord/actions/runs/1" }] });
    await show("en");
    const line = container.querySelector("[data-code-check-result]")!;
    expect(line.getAttribute("data-code-check-result")).toBe("ok");
    expect(line.textContent).toContain("7 minutes ago: no difference found.");
    expect(line.querySelector("a")?.getAttribute("href")).toBe("https://github.com/konrad-dahl/TheCord/actions/runs/1");
    const requested = String((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(requested).toContain("https://api.github.com/repos/konrad-dahl/TheCord/actions/workflows/outside-check.yml/runs");
  });

  it("shows a failed run as failed, in Swedish too", async () => {
    answer({ workflow_runs: [{ run_started_at: new Date(Date.now() - 60_000).toISOString(), conclusion: "failure", html_url: "https://github.com/x" }] });
    await show("sv");
    const line = container.querySelector("[data-code-check-result]")!;
    expect(line.getAttribute("data-code-check-result")).toBe("failed");
    expect(line.textContent).toContain("för 1 minut sedan: kontrollen misslyckades.");
  });

  it("says plainly when GitHub cannot be read, and still gives the link", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await show("en");
    expect(container.textContent).toContain(codeCheckText.en.outside.unreadable);
    expect(container.querySelector(`a[href="${OUTSIDE_RUNS_PAGE}"]`)).not.toBeNull();
    answer({}, false);
    act(() => root.unmount());
    root = createRoot(container);
    await show("en");
    expect(container.textContent).toContain(codeCheckText.en.outside.unreadable);
  });

  it("is linked from the strip in the chat, in the language of the page", async () => {
    vi.stubGlobal("fetch", vi.fn());
    for (const lang of ["en", "sv"] as const) {
      await act(async () => {
        root.render(
          <I18nProvider lang={lang}>
            <BuildInfo />
          </I18nProvider>,
        );
      });
      await act(async () => setBuildPinFrom({ sequence: 1, hash: "sha384-m", key: "sha384-k", commit: "a".repeat(40), publicKey: README_BUILD_KEY }));
      const link = container.querySelector("a[data-build-info-check]")!;
      expect(link.getAttribute("href")).toBe(pathTo(lang, "codeCheck"));
      expect(link.textContent).toContain(codeCheckText[lang].stripLink);
      await act(async () => setBuildPinFrom(null));
    }
  });
});
