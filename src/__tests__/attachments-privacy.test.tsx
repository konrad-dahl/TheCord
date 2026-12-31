// The files as personal data: both policies say what is stored, who sees it, how long it stays, and what the export and
// the deletion do with it; the pages carry it; the Swedish and English texts agree; and docs/privacy-and-data.md says the same.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type Lang, type LegalDoc } from "@/i18n/dictionary";
import { legalTexts } from "@/i18n/legal";
import PrivacyPage from "@/site/pages/PrivacyPage";

const find = (doc: LegalDoc, title: RegExp) => {
  const found = doc.sections.find((candidate) => title.test(candidate.title));
  expect(found, String(title)).toBeDefined();
  return JSON.stringify(found);
};

const names: Record<Lang, { stored: RegExp; sees: RegExp; keeps: RegExp; export: RegExp; file: RegExp }> = {
  en: { stored: /What we store/, sees: /Who sees what/, keeps: /How long we keep/, export: /Export and deletion/, file: /reactions and files, as ciphertext|\*\*Files\*\*/ },
  sv: { stored: /Vilka uppgifter vi sparar/, sees: /Vem som ser vad/, keeps: /Hur länge vi sparar/, export: /Exportera och radera/, file: /reaktioner och filer, som chiffertext|\*\*Filer\*\*/ },
};

describe.each(["en", "sv"] as Lang[])("the privacy policy in %s", (lang) => {
  const policy = legalTexts[lang].privacy;
  const n = names[lang];

  it("lists the files among what is stored: as ciphertext, with no name or type, and with the account that uploaded them", () => {
    const stored = find(policy, n.stored);
    expect(stored).toMatch(n.file);
    expect(stored).toMatch(lang === "en" ? /the name or the type of a file, or any key/ : /en fils namn eller typ, och ingen nyckel/);
    expect(stored).toMatch(lang === "en" ? /the account that uploaded it/ : /vilket konto som laddade upp den/);
  });

  it("says who can open a file: the people who can read the message", () => {
    const sees = find(policy, n.sees);
    expect(sees).toMatch(n.file);
    expect(sees).toMatch(lang === "en" ? /Only the people who can read the message can open the file/ : /Bara de som kan läsa meddelandet kan öppna filen/);
  });

  it("says what removes a file", () => {
    const keeps = find(policy, n.keeps);
    expect(keeps).toMatch(n.file);
    expect(keeps).toMatch(lang === "en" ? /removed when its message is deleted/ : /tas bort när dess meddelande raderas/);
    expect(keeps).toMatch(lang === "en" ? /when the account that stored it is deleted/ : /när kontot som sparade den raderas/);
  });

  it("names the files in the export and in the deletion", () => {
    const text = find(policy, n.export);
    expect(text).toMatch(lang === "en" ? /details of the files you uploaded/ : /uppgifter om filerna du har laddat upp/);
    expect(text).toMatch(lang === "en" ? /every file you uploaded, from the database and from the server's disk/ : /varje fil du laddat upp, från databasen och från serverns disk/);
  });
});

describe("the policy in both languages", () => {
  it("has the same sections, blocks and list lengths, with the file bullet in the same place of each list", () => {
    const shape = (doc: LegalDoc) => doc.sections.map((s) => s.blocks.map((b) => (Array.isArray(b) ? b.length : 0)));
    expect(shape(legalTexts.sv.privacy)).toEqual(shape(legalTexts.en.privacy));
    // section 0 is the short summary, 1 the controller
    for (const index of [2, 4, 7]) {
      const at = (lang: Lang) => legalTexts[lang].privacy.sections[index].blocks.flat().findIndex((line) => names[lang].file.test(line));
      expect(at("en"), `section ${index}`).toBeGreaterThan(-1);
      expect(at("sv"), `section ${index}`).toBe(at("en"));
    }
  });
});

describe("the pages", () => {
  it.each([
    ["en", "<strong>Files</strong>", "Only the people who can read the message can open the file"],
    ["sv", "<strong>Filer</strong>", "Bara de som kan läsa meddelandet kan öppna filen"],
  ] as [Lang, string, string][])("/en/privacy and /integritet show the files, in %s", (lang, heading, sentence) => {
    const html = renderToStaticMarkup(<PrivacyPage lang={lang} />);
    expect(html).toContain(heading);
    expect(html).toContain(sentence);
  });
});

describe("the privacy page of the docs", () => {
  const readme = readFileSync("docs/privacy-and-data.md", "utf8");
  const privacy = readme.slice(readme.indexOf("## Privacy and data"), readme.indexOf("## Guidelines, reporting"));

  it("names the files, where they are kept and what removes them", () => {
    expect(privacy).toMatch(/Attachment/);
    expect(privacy).toMatch(/UPLOADS_DIR/);
    expect(privacy).toMatch(/\/api\/attachments/);
    expect(privacy).toMatch(/a day|24 hours/);
  });
});

