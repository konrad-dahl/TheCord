// The privacy policy and the terms: the same sections in both languages, every link in them leads somewhere, and the
// pages and the footer carry them.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Footer from "@/components/Footer";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";
import { legalTexts } from "@/i18n/legal";
import { TERMS_VERSION } from "@/lib/terms";
import AccessibilityPage from "@/site/pages/AccessibilityPage";
import GuidelinesPage from "@/site/pages/GuidelinesPage";
import NoticePage from "@/site/pages/NoticePage";
import PrivacyPage from "@/site/pages/PrivacyPage";
import ReportPage from "@/site/pages/ReportPage";
import TermsPage from "@/site/pages/TermsPage";
import { CONTACT_EMAIL, LINK_NAMES, parseInline } from "@/site/RichText";
import { pageMetadata } from "@/site/seo";
import { pathTo, routes } from "@/site/routes";

const langs: Lang[] = ["en", "sv"];
const docs = (lang: Lang): [string, LegalDoc][] => [
  ["privacy", legalTexts[lang].privacy],
  ["terms", legalTexts[lang].terms],
];
const pages = (lang: Lang): [string, LegalDoc][] => [
  ...docs(lang),
  ["guidelines", legalTexts[lang].guidelines],
  ["report", legalTexts[lang].report],
  ["notice", legalTexts[lang].notice],
  ["accessibility", dictionary[lang].accessibility],
];
const sentences = (doc: LegalDoc) => doc.sections.flatMap((s) => s.blocks.flat());

describe("legal texts", () => {
  it("hold the same sections, blocks and list lengths in both languages", () => {
    for (const key of ["privacy", "terms", "guidelines", "report", "notice", "accessibility"] as const) {
      const shape = (doc: LegalDoc) =>
        doc.sections.map((s) => s.blocks.map((b) => (Array.isArray(b) ? b.length : 0)));
      const doc = (lang: Lang) => (key === "accessibility" ? dictionary[lang].accessibility : legalTexts[lang][key]);
      expect(shape(doc("sv"))).toEqual(shape(doc("en")));
    }
  });
  it("apply from the terms version in both languages, one date for every page but the privacy policy and the accessibility statement, which have their own", () => {
    for (const lang of langs) {
      for (const [name, doc] of pages(lang)) {
        const own: Record<string, string> = { privacy: "2026-12-31", accessibility: "2026-12-31" };
        expect(doc.applies, `${lang} ${name}`).toContain(own[name] ?? TERMS_VERSION);
      }
    }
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
      const privacy = sentences(legalTexts[lang].privacy).join(" ");
      expect(privacy).toContain(CONTACT_EMAIL);
      expect(privacy).toContain("(imy)");
      expect(sentences(legalTexts[lang].terms).join(" ")).toContain(CONTACT_EMAIL);
    }
  });
  it("point the guidelines and the report page at the contact address, the terms and the private vulnerability reporting", () => {
    for (const lang of langs) {
      const report = sentences(legalTexts[lang].report).join(" ");
      expect(report).toContain(CONTACT_EMAIL);
      expect(report).toContain("](security)");
      expect(report).toContain("112");
      expect(sentences(legalTexts[lang].guidelines).join(" ")).toContain("](terms)");
      expect(sentences(dictionary[lang].accessibility).join(" ")).toContain(CONTACT_EMAIL);
    }
  });
  it("state the minimum age that the terms state", () => {
    for (const lang of langs) {
      expect(sentences(legalTexts[lang].terms).join(" ")).toContain("13");
      expect(sentences(legalTexts[lang].guidelines).join(" ")).toContain("13");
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
        ["notice", NoticePage],
        ["accessibility", AccessibilityPage],
      ] as const) {
        const html = renderToStaticMarkup(<Page lang={lang} />);
        const doc = key === "accessibility" ? dictionary[lang].accessibility : legalTexts[lang][key];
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
    for (const key of ["privacy", "terms", "guidelines", "report", "notice", "accessibility"] as const) {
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
      for (const key of ["guidelines", "report", "notice", "accessibility"] as const) {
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

describe("direct messages in the texts", () => {
  const text = (doc: LegalDoc) => sentences(doc).join("\n");
  const section = (doc: LegalDoc, title: string) => doc.sections.find((s) => s.title === title)!;

  it("say that only the two people in a conversation see a direct message", () => {
    expect(text(legalTexts.en.privacy)).toMatch(/readable by the two people in the conversation, on their devices, and by nobody else/);
    expect(text(legalTexts.sv.privacy)).toMatch(/kan läsas av de två personerna i konversationen, på sina enheter, och av ingen annan/);
  });

  it("say what the export holds of them and what deleting the account does with them", () => {
    const en = text({ ...legalTexts.en.privacy, sections: [section(legalTexts.en.privacy, "Export and deletion")] });
    expect(en).toContain("It cannot hold what the server cannot read.");
    expect(en).toContain("The encrypted messages you sent stay in the conversations and servers they were sent in");
    expect(en).toContain("Deleted user");
    const sv = text({ ...legalTexts.sv.privacy, sections: [section(legalTexts.sv.privacy, "Exportera och radera")] });
    expect(sv).toContain("Den kan inte innehålla det servern inte kan läsa.");
    expect(sv).toContain("De krypterade meddelandena du skickade ligger kvar i de konversationer och servrar där de skickades");
    expect(sv).toContain("Raderad användare");
  });

  it("say how long they are kept, including when both accounts are gone", () => {
    expect(text(legalTexts.en.privacy)).toContain("A conversation is deleted, with all the ciphertext we hold of it, when both people's accounts are gone.");
    expect(text(legalTexts.sv.privacy)).toContain("En konversation raderas, med all chiffertext vi har av den, när båda personernas konton är borta.");
  });

  it("give the report page a section on reporting a direct message, in both languages", () => {
    expect(legalTexts.en.report.sections.map((s) => s.title)).toContain("Report a direct message");
    expect(legalTexts.sv.report.sections.map((s) => s.title)).toContain("Rapportera ett direktmeddelande");
    expect(text({ ...legalTexts.en.report, sections: [section(legalTexts.en.report, "Report a direct message")] })).toContain("owners and moderators of a server cannot act on one");
    expect(text({ ...legalTexts.sv.report, sections: [section(legalTexts.sv.report, "Rapportera ett direktmeddelande")] })).toContain("ägare och moderatorer kan inte agera på ett");
  });
});

describe("the terms, the guidelines and the notice page after the legal audit (a private person's project)", () => {
  const text = (doc: LegalDoc) => sentences(doc).join("\n");
  const removal = { en: "Content we may remove, and how we decide", sv: "Innehåll vi kan ta bort, och hur vi beslutar" };
  it("say the same about who runs TheCord in the privacy policy, the terms, the notice page and the accessibility statement: Konrad Dahl as a private person, reached at the one contact address", () => {
    for (const lang of langs) {
      const docs = legalTexts[lang];
      {
        for (const key of ["privacy", "terms", "notice", "accessibility"] as const) {
          const all = text(key === "accessibility" ? dictionary[lang].accessibility : docs[key as keyof typeof docs]);
          expect(all, `${lang} ${key}`).toMatch(/Konrad Dahl/);
          expect(all, `${lang} ${key}`).toMatch(lang === "en" ? /as a private person/ : /som privatperson/);
          expect(all, `${lang} ${key}`).toContain(CONTACT_EMAIL);
        }
      }
    }
  });

  it("give no postal address and no organisation number anywhere in the legal texts", () => {
    for (const lang of langs) {
      const docs = legalTexts[lang];
      {
        for (const key of ["privacy", "terms", "guidelines", "report", "notice"] as const) {
          expect(text(docs[key]), `${lang} ${key}`).not.toMatch(/organisation number|organisationsnummer|postcode|postnummer|street address|gatuadress/i);
        }
      }
    }
  });

  it("hold a section on what may be removed, who decides, what we can do and how to disagree, in both languages", () => {
    for (const lang of langs) {
      const docs = legalTexts[lang];
      {
        const section = docs.terms.sections.find((s) => s.title === removal[lang]);
        expect(section, lang).toBeDefined();
        expect(section!.blocks).toHaveLength(4);
        const all = section!.blocks.flat().join("\n");
        expect(all, lang).toContain("](guidelines)");
        expect(all, lang).toContain(CONTACT_EMAIL);
        expect(all, lang).toContain("(IMY)");
      }
    }
  });

  it("promise no period: no six months, no 14 days, no 30 days, and no duty under the Digital Services Act or consumer law", () => {
    const promise = /six months|sex månader|14 days|14 dagar|30 days|30 dagar|Digital Services Act|digitala tjänster|Digitaliseringsmyndigheten|PTS|consumer|konsument|Polismyndigheten/;
    for (const lang of langs) {
      const docs = legalTexts[lang];
      {
        for (const key of ["terms", "guidelines", "report", "notice"] as const) {
          expect(text(docs[key]), `${lang} ${key}`).not.toMatch(promise);
        }
      }
    }
  });

  it("make the guidelines part of the terms, in the terms and in the guidelines", () => {
    for (const lang of langs) {
      const docs = legalTexts[lang];
      {
        const conduct = docs.terms.sections.find((s) => s.title === (lang === "en" ? "Conduct and moderation" : "Uppförande och moderering"))!;
        expect(conduct.blocks.flat().join("\n"), lang).toContain("](guidelines)");
        const about = docs.guidelines.sections[0].blocks.flat().join("\n");
        expect(about, lang).toContain("](terms)");
        expect(about, lang).not.toMatch(/terms decide|det är villkoren som gäller/);
      }
    }
  });

  it("describe illegal content as what breaks Swedish law", () => {
    for (const lang of langs) {
      const docs = legalTexts[lang];
      {
        const list = docs.guidelines.sections.find((s) => s.title === (lang === "en" ? "What is not allowed" : "Vad som inte är tillåtet"))!.blocks[1] as string[];
        expect(list[0], lang).toMatch(lang === "en" ? /Swedish law/ : /svensk lag/);
      }
    }
  });

  it("say what the acceptance screen says and what the product does when the terms change", () => {
    const gate = { en: dictionary.en.termsGate, sv: dictionary.sv.termsGate };
    for (const lang of langs) {
      const docs = legalTexts[lang];
      {
        const account = docs.terms.sections.find((s) => s.title === (lang === "en" ? "Account and sign-in" : "Konto och inloggning"))!.blocks.flat().join("\n");
        expect(account, lang).toContain(gate[lang].accept);
        const changes = docs.terms.sections.find((s) => s.title === (lang === "en" ? "Changes" : "Ändringar"))!.blocks.flat().join("\n");
        expect(changes, lang).not.toMatch(lang === "en" ? /If you keep using TheCord after a change/ : /Fortsätter du använda TheCord efter en ändring/);
        expect(changes, lang).toMatch(lang === "en" ? /accept the new terms/ : /godkänner de nya villkoren/);
      }
    }
  });

  it("name the button the notice page tells people to press, as the app words it", () => {
    for (const lang of langs) {
      const label = dictionary[lang].pins.copyLink;
      expect(text(legalTexts[lang].notice)).toContain(label);
    }
  });

  it("tell the in-app reporter who reads the report and where to write about illegal content", () => {
    for (const lang of langs) {
      const safety = dictionary[lang].safety;
      expect(safety.reportInServer).toContain(CONTACT_EMAIL);
      for (const line of [safety.reportInServer, safety.reportPersonToSiteOwner]) {
        expect(line).not.toMatch(/never told|kan inte se den\./);
      }
    }
  });
});
