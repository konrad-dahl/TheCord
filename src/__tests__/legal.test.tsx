// The privacy policy and the terms: the same sections in both languages, every link in them leads somewhere, and the
// pages and the footer carry them.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Footer from "@/components/Footer";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";
import AccessibilityPage from "@/site/pages/AccessibilityPage";
import GuidelinesPage from "@/site/pages/GuidelinesPage";
import PrivacyPage from "@/site/pages/PrivacyPage";
import ReportPage from "@/site/pages/ReportPage";
import TermsPage from "@/site/pages/TermsPage";
import { CONTACT_EMAIL, LINK_NAMES, parseInline } from "@/site/RichText";
import { pageMetadata } from "@/site/seo";
import { pathTo, routes } from "@/site/routes";

const langs: Lang[] = ["en", "sv"];
const docs = (lang: Lang): [string, LegalDoc][] => [
  ["privacy", dictionary[lang].privacy],
  ["terms", dictionary[lang].terms],
];
const pages = (lang: Lang): [string, LegalDoc][] => [
  ...docs(lang),
  ["guidelines", dictionary[lang].guidelines],
  ["report", dictionary[lang].report],
  ["accessibility", dictionary[lang].accessibility],
];
const sentences = (doc: LegalDoc) => doc.sections.flatMap((s) => s.blocks.flat());

describe("legal texts", () => {
  it("hold the same sections, blocks and list lengths in both languages", () => {
    for (const key of ["privacy", "terms", "guidelines", "report", "accessibility"] as const) {
      const shape = (doc: LegalDoc) =>
        doc.sections.map((s) => s.blocks.map((b) => (Array.isArray(b) ? b.length : 0)));
      expect(shape(dictionary.sv[key])).toEqual(shape(dictionary.en[key]));
    }
  });
  it("apply from 2026-12-14 in both languages", () => {
    for (const lang of langs) for (const [, doc] of pages(lang)) expect(doc.applies).toContain("2026-12-14");
  });
  it("name every link they use and leave no markup behind", () => {
    for (const lang of langs) {
      for (const [, doc] of pages(lang)) {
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
  it("point the guidelines and the report page at the contact address, the terms and the private vulnerability reporting", () => {
    for (const lang of langs) {
      const report = sentences(dictionary[lang].report).join(" ");
      expect(report).toContain(CONTACT_EMAIL);
      expect(report).toContain("](security)");
      expect(report).toContain("112");
      expect(sentences(dictionary[lang].guidelines).join(" ")).toContain("](terms)");
      expect(sentences(dictionary[lang].accessibility).join(" ")).toContain(CONTACT_EMAIL);
    }
  });
  it("state the minimum age that the terms state", () => {
    for (const lang of langs) {
      expect(sentences(dictionary[lang].terms).join(" ")).toContain("13");
      expect(sentences(dictionary[lang].guidelines).join(" ")).toContain("13");
    }
  });
  it("name Konrad Dahl as the person who runs the service", () => {
    for (const lang of langs) for (const [, doc] of docs(lang)) expect(sentences(doc).join(" ")).toContain("Konrad Dahl");
  });
});

describe("legal pages", () => {
  it("render every section of the text in the language of the address", () => {
    for (const lang of langs) {
      for (const [key, Page] of [
        ["privacy", PrivacyPage],
        ["terms", TermsPage],
        ["guidelines", GuidelinesPage],
        ["report", ReportPage],
        ["accessibility", AccessibilityPage],
      ] as const) {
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
  it("link the pages of the help set to each other in the language of the address", () => {
    for (const lang of langs) {
      const guidelines = renderToStaticMarkup(<GuidelinesPage lang={lang} />);
      expect(guidelines).toContain(`href="${pathTo(lang, "terms")}"`);
      expect(guidelines).toContain(`href="${pathTo(lang, "report")}"`);
      const report = renderToStaticMarkup(<ReportPage lang={lang} />);
      expect(report).toContain(`href="${pathTo(lang, "guidelines")}"`);
      expect(report).toContain('href="mailto:contact@konradsystems.se"');
      expect(report).toContain('href="https://github.com/konrad-dahl/TheCord/security"');
      expect(renderToStaticMarkup(<AccessibilityPage lang={lang} />)).toContain(`href="${pathTo(lang, "report")}"`);
    }
  });
  it("are public pages with their own canonical address and both languages as alternates", () => {
    for (const key of ["privacy", "terms", "guidelines", "report", "accessibility"] as const) {
      const meta = pageMetadata("en", key, { title: "T", description: "D" });
      expect(meta.robots).toBeUndefined();
      expect(meta.alternates?.canonical).toBe(routes.en[key]);
      expect(meta.alternates?.languages).toMatchObject({ "en-GB": routes.en[key], "sv-SE": routes.sv[key], "x-default": routes.sv[key] });
    }
    const meta = pageMetadata("sv", "guidelines", { title: "T", description: "D" });
    expect(meta.alternates?.canonical).toBe("/riktlinjer");
    expect(meta.alternates?.languages).toMatchObject({ "en-GB": "/en/guidelines", "sv-SE": "/riktlinjer", "x-default": "/riktlinjer" });
  });
});

describe("footer", () => {
  it("carries the legal and help links in a row above the bottom line", () => {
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
      for (const key of ["guidelines", "report", "accessibility"] as const) {
        expect(row).toContain(`href="${pathTo(lang, key)}"`);
        expect(row).toContain(t[key]);
      }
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
