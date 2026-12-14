// The privacy policy and the terms: the same sections in both languages, every link in them leads somewhere, and the
// pages and the footer carry them.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Footer from "@/components/Footer";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";
import PrivacyPage from "@/site/pages/PrivacyPage";
import TermsPage from "@/site/pages/TermsPage";
import { CONTACT_EMAIL, LINK_NAMES, parseInline } from "@/site/RichText";
import { pageMetadata } from "@/site/seo";
import { pathTo } from "@/site/routes";

const langs: Lang[] = ["en", "sv"];
const docs = (lang: Lang): [string, LegalDoc][] => [
  ["privacy", dictionary[lang].privacy],
  ["terms", dictionary[lang].terms],
];
const sentences = (doc: LegalDoc) => doc.sections.flatMap((s) => s.blocks.flat());

describe("legal texts", () => {
  it("hold the same sections, blocks and list lengths in both languages", () => {
    for (const key of ["privacy", "terms"] as const) {
      const shape = (doc: LegalDoc) =>
        doc.sections.map((s) => s.blocks.map((b) => (Array.isArray(b) ? b.length : 0)));
      expect(shape(dictionary.sv[key])).toEqual(shape(dictionary.en[key]));
    }
  });
  it("apply from 2026-12-14 in both languages", () => {
    for (const lang of langs) for (const [, doc] of docs(lang)) expect(doc.applies).toContain("2026-12-14");
  });
  it("name every link they use and leave no markup behind", () => {
    for (const lang of langs) {
      for (const [, doc] of docs(lang)) {
        for (const sentence of [...sentences(doc), dictionary[lang].landing.consent]) {
          for (const part of parseInline(sentence)) {
            if (part.kind === "link") expect(LINK_NAMES).toContain(part.name);
            expect(part.text).not.toMatch(/\*\*|`|\]\(|\[/);
          }
        }
      }
    }
  });
  it("give the contact address and the supervisory authority", () => {
    for (const lang of langs) {
      const privacy = sentences(dictionary[lang].privacy).join(" ");
      expect(privacy).toContain(CONTACT_EMAIL);
      expect(privacy).toContain("(imy)");
      expect(sentences(dictionary[lang].terms).join(" ")).toContain(CONTACT_EMAIL);
    }
  });
  it("name Konrad Dahl as the person who runs the service", () => {
    for (const lang of langs) for (const [, doc] of docs(lang)) expect(sentences(doc).join(" ")).toContain("Konrad Dahl");
  });
});

describe("legal pages", () => {
  it("render every section of the text in the language of the address", () => {
    for (const lang of langs) {
      for (const [key, Page] of [["privacy", PrivacyPage], ["terms", TermsPage]] as const) {
        const html = renderToStaticMarkup(<Page lang={lang} />);
        const doc = dictionary[lang][key];
        expect(html).toContain(`<h1 class="page-title">${doc.title}</h1>`);
        expect((html.match(/<h2 /g) ?? []).length).toBe(doc.sections.length);
        expect(html).not.toMatch(/\*\*|\]\(/);
      }
    }
  });
  it("link the other page of the pair in the language of the address", () => {
    expect(renderToStaticMarkup(<PrivacyPage lang="sv" />)).toContain(`href="${pathTo("sv", "terms")}"`);
    expect(renderToStaticMarkup(<TermsPage lang="en" />)).toContain(`href="${pathTo("en", "privacy")}"`);
  });
  it("are public pages with their own canonical address and both languages as alternates", () => {
    const meta = pageMetadata("en", "privacy", { title: "T", description: "D" });
    expect(meta.robots).toBeUndefined();
    expect(meta.alternates?.canonical).toBe("/en/privacy");
    expect(meta.alternates?.languages).toMatchObject({ "en-GB": "/en/privacy", "sv-SE": "/integritet", "x-default": "/integritet" });
  });
});

describe("footer", () => {
  it("carries the two legal links in a row above the bottom line", () => {
    for (const lang of langs) {
      const html = renderToStaticMarkup(
        <I18nProvider lang={lang}>
          <Footer signedIn={false} />
        </I18nProvider>,
      );
      const t = dictionary[lang].footer;
      const legal = html.indexOf('class="footer-legal"');
      const bottom = html.indexOf('class="footer-bottom"');
      expect(legal).toBeGreaterThan(-1);
      expect(legal).toBeLessThan(bottom);
      const row = html.slice(legal, bottom);
      expect(row).toContain(`href="${pathTo(lang, "privacy")}"`);
      expect(row).toContain(`href="${pathTo(lang, "terms")}"`);
      expect(row).toContain(t.privacy);
      expect(row).toContain(t.terms);
      // The bottom line keeps its own text and links.
      expect(html.slice(bottom)).toContain(t.builtBy);
      expect(html.slice(bottom)).toContain(t.source);
    }
  });
  it("words the sign-in note on the start page as a link to the terms and a link to the privacy policy", () => {
    for (const lang of langs) {
      const parts = parseInline(dictionary[lang].landing.consent);
      const names = parts.filter((p) => p.kind === "link").map((p) => (p.kind === "link" ? p.name : ""));
      expect(names).toEqual(["terms", "privacy"]);
    }
  });
});
