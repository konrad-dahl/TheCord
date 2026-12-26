// The files as personal data: both policies say what is stored, who sees it, how long it stays, and what the export and
// the deletion do with it; the pages carry it; the Swedish and English texts agree; and docs/privacy-and-data.md says the same.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";
import PrivacyPage from "@/site/pages/PrivacyPage";

const find = (doc: LegalDoc, title: RegExp) => {
  const found = doc.sections.find((candidate) => title.test(candidate.title));
  expect(found, String(title)).toBeDefined();
  return JSON.stringify(found);
};

const names: Record<Lang, { stored: RegExp; sees: RegExp; keeps: RegExp; export: RegExp; file: RegExp }> = {
  en: { stored: /What we store/, sees: /Who sees what/, keeps: /How long we keep/, export: /Export and deletion/, file: /\*\*Files/ },
  sv: { stored: /Vilka uppgifter vi sparar/, sees: /Vem som ser vad/, keeps: /Hur länge vi sparar/, export: /Exportera och radera/, file: /\*\*Filer/ },
};

describe.each(["en", "sv"] as Lang[])("the privacy policy in %s", (lang) => {
  const policy = dictionary[lang].privacy;
  const n = names[lang];

  it("lists the files among what is stored: where the bytes are, and the name, type found from the contents, size and time in the database", () => {
    const stored = find(policy, n.stored);
    expect(stored).toMatch(n.file);
    expect(stored).toMatch(lang === "en" ? /type as found from the file's contents/ : /typ som den framgår av filens innehåll/);
    expect(stored).toMatch(lang === "en" ? /25 MB/ : /25 MB/);
    expect(stored).toMatch(lang === "en" ? /up to 5 per message/ : /upp till 5 per meddelande/);
    expect(stored).toMatch(lang === "en" ? /server's disk under a random name/ : /serverns disk under ett slumpmässigt namn/);
  });

  it("says who can open a file: the people who may read the message, and only the uploader before it is sent, at no public address", () => {
    const sees = find(policy, n.sees);
    expect(sees).toMatch(n.file);
    expect(sees).toMatch(lang === "en" ? /no public address/ : /ingen offentlig adress/);
    expect(sees).toMatch(lang === "en" ? /not yet sent can be opened by you only/ : /inte skickat kan bara du öppna/);
    expect(sees).toMatch(lang === "en" ? /every other file is only offered as a download/ : /alla andra filer erbjuds bara som nedladdning/);
  });

  it("says how long a file stays, including the one that was never sent", () => {
    const keeps = find(policy, n.keeps);
    expect(keeps).toMatch(n.file);
    expect(keeps).toMatch(lang === "en" ? /never sent is removed once it is more than a day old/ : /aldrig skickat tas bort när den är mer än ett dygn gammal/);
    expect(keeps).toMatch(lang === "en" ? /when you delete your account/ : /när du raderar kontot/);
  });

  it("names the files in the export and in each step of the deletion", () => {
    const text = find(policy, n.export);
    expect(text).toMatch(lang === "en" ? /the files you have uploaded/ : /filerna du har laddat upp/);
    expect(text).toMatch(lang === "en" ? /contents of the files are not in the JSON file/ : /filernas innehåll finns inte i JSON-filen/);
    expect(text).toMatch(lang === "en" ? /every file you uploaded, from the database and from the server's disk/ : /varje fil du har laddat upp, ur databasen och från serverns disk/);
    expect(text).toMatch(lang === "en" ? /its messages, files and icon when you are the only member/ : /sina meddelanden, filer och sin ikon när du är den enda medlemmen/);
    expect(text).toMatch(lang === "en" ? /files you attached to them are deleted/ : /filerna du bifogade till dem raderas/);
    expect(text).toMatch(lang === "en" ? /without the files you attached/ : /utan filerna du bifogade/);
  });
});

describe("the policy in both languages", () => {
  it("has the same sections, blocks and list lengths, with the file bullet in the same place of each list", () => {
    const shape = (doc: LegalDoc) => doc.sections.map((s) => s.blocks.map((b) => (Array.isArray(b) ? b.length : 0)));
    expect(shape(dictionary.sv.privacy)).toEqual(shape(dictionary.en.privacy));
    // section 0 is the short summary, 1 the controller
    for (const index of [2, 4, 5]) {
      const at = (lang: Lang) => dictionary[lang].privacy.sections[index].blocks.flat().findIndex((line) => names[lang].file.test(line));
      expect(at("en"), `section ${index}`).toBeGreaterThan(-1);
      expect(at("sv"), `section ${index}`).toBe(at("en"));
    }
  });
});

describe("the pages", () => {
  it.each([
    ["en", "<strong>Files:</strong>", "no public address"],
    ["sv", "<strong>Filer:</strong>", "ingen offentlig adress"],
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

