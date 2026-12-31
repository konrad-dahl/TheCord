// @vitest-environment node
// The privacy policy says what the newsletter sign-up stores, and this test holds it to the table: every column of
// WaitlistSignup is named in the text of both languages, a column added without a sentence fails, and the reasons, the time
// kept and who receives it are all there. The consent line is pinned to its version: change the words and the test asks for a new version.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";
import { legalTexts } from "@/i18n/legal";
import { WAITLIST_CONSENT_VERSION } from "@/lib/beta";

const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");
const model = /model WaitlistSignup \{([\s\S]*?)\n\}/.exec(schema)![1];
const columns = model
  .split("\n")
  .map((line) => /^\s+(\w+)\s+\w+/.exec(line)?.[1])
  .filter((name): name is string => Boolean(name));

/** What each stored column is called in the policy, in each language. A column that is not here has no sentence, and fails. */
const NAMED: Record<string, Record<Lang, RegExp>> = {
  email: { en: /your email address/i, sv: /din e-postadress/i },
  lang: { en: /the language of the page/i, sv: /språket på sidan/i },
  createdAt: { en: /the time you signed up/i, sv: /tiden du anmälde dig/i },
  consentVersion: { en: /the version of the consent line/i, sv: /vilken version av samtyckesraden/i },
};
/** The id is a random key of the row and holds nothing about the person. */
const NOT_ABOUT_THE_PERSON = ["id"];

function section(lang: Lang): { doc: LegalDoc; text: string; title: string } {
  const doc = legalTexts[lang].privacy;
  const found = doc.sections.find((s) => (lang === "en" ? /newsletter sign-up/i : /anmälan till nyhetsbrevet/i).test(s.title))!;
  return { doc, title: found.title, text: JSON.stringify(found.blocks) };
}

describe("the privacy text and the WaitlistSignup table", () => {
  it("finds the table and its columns", () => {
    expect(columns).toEqual(expect.arrayContaining(["id", "email", "lang", "consentVersion", "createdAt"]));
  });

  it("names every column that is about the person, in both languages, and no column goes without", () => {
    for (const column of columns.filter((c) => !NOT_ABOUT_THE_PERSON.includes(c))) {
      expect(NAMED[column], `the column ${column} needs a sentence in the privacy policy and an entry in NAMED`).toBeDefined();
      for (const lang of ["en", "sv"] as const) expect(section(lang).text, `${column} in ${lang}`).toMatch(NAMED[column][lang]);
    }
    expect(Object.keys(NAMED).sort()).toEqual(columns.filter((c) => !NOT_ABOUT_THE_PERSON.includes(c)).sort());
  });

  it("says nothing else is kept: no name, no IP address, no device, no account", () => {
    expect(section("en").text).toMatch(/no name, no IP address and no device information/);
    expect(section("sv").text).toMatch(/inget namn, ingen IP-adress och ingen information om din enhet/);
  });

  it("says why, on what basis, for how long and who receives it, in both languages", () => {
    const en = section("en").text;
    const sv = section("sv").text;
    expect(en).toMatch(/write to you once, when TheCord opens/);
    expect(sv).toMatch(/skriva till dig en gång, när TheCord öppnar/);
    expect(en).toMatch(/consent, article 6\.1\(a\)/);
    expect(sv).toMatch(/samtycke, artikel 6\.1 a/);
    expect(en).toMatch(/until the announcement that TheCord has opened has been sent, plus 12 months, or until you ask us to delete it/);
    expect(sv).toMatch(/tills meddelandet om att TheCord har öppnat har skickats plus 12 månader, eller tills du ber oss radera den/);
    expect(en).toMatch(/contact@konradsystems\.se/);
    expect(sv).toMatch(/contact@konradsystems\.se/);
    expect(en).toMatch(/\*\*Who receives it:\*\* the address stays in our own database/);
    expect(sv).toMatch(/\*\*Vem som tar emot den:\*\* adressen ligger kvar i vår egen databas/);
  });

  it("is also on the list of how long the data is kept, and no longer says that no processing rests on consent", () => {
    for (const lang of ["en", "sv"] as const) {
      const whole = JSON.stringify(legalTexts[lang].privacy);
      expect(whole).toMatch(lang === "en" ? /\*\*Newsletter sign-up:\*\* until the announcement/ : /\*\*Anmälan till nyhetsbrevet:\*\* tills meddelandet/);
      expect(whole).not.toMatch(/no processing rests on consent|ingen behandling bygger på samtycke/);
    }
  });

  it("says on that list that deleting your data under Settings with the same address removes it (account-deletion-choices.test.ts)", () => {
    expect(JSON.stringify(legalTexts.en.privacy)).toContain("until you delete your data under Settings with the same address");
    expect(JSON.stringify(legalTexts.sv.privacy)).toContain("tills du raderar dina uppgifter under Inställningar med samma adress");
  });

  it("tells that the form sets no cookie and sends no mail, which the route does (waitlist-api.test.ts)", () => {
    expect(section("en").text).toMatch(/sets no cookie and sends no email/);
    expect(section("sv").text).toMatch(/sätter ingen kaka och skickar inget e-postmeddelande/);
  });

  it("is in the same place in both languages", () => {
    const index = (lang: Lang) => legalTexts[lang].privacy.sections.findIndex((s) => s.title === section(lang).title);
    expect(index("en")).toBeGreaterThan(-1);
    expect(index("sv")).toBe(index("en"));
  });
});

describe("the consent line and its version", () => {
  // The words each version of the line was shown in. A line that changes in meaning gets a new WAITLIST_CONSENT_VERSION (src/lib/beta.ts), and
  // its fingerprint is added here, so a row in the table always says which words the person agreed to.
  const FINGERPRINTS: Record<string, { en: string; sv: string }> = {
    "2026-12-15": { en: "a1fc449e", sv: "bba0282d" },
  };
  const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);

  it("has the fingerprint of the current version", () => {
    const known = FINGERPRINTS[WAITLIST_CONSENT_VERSION];
    expect(known, `add the fingerprints of version ${WAITLIST_CONSENT_VERSION}`).toBeDefined();
    expect({ en: fingerprint(dictionary.en.landing.beta.consent), sv: fingerprint(dictionary.sv.landing.beta.consent) }).toEqual(known);
  });

  it("names what is stored, so the person agrees to the same words as the policy has", () => {
    expect(dictionary.en.landing.beta.consent).toMatch(/email address, the language of this page and the time/);
    expect(dictionary.sv.landing.beta.consent).toMatch(/e-postadress, språket på den här sidan och tiden/);
  });
});

describe("the migration", () => {
  const dir = join(__dirname, "../../prisma/migrations");
  const name = readdirSync(dir).find((e) => e.endsWith("_beta_waitlist"))!;
  const sql = readFileSync(join(dir, name, "migration.sql"), "utf8");
  const body = sql.replace(/^--.*$/gm, "");

  it("creates the two tables, with the columns of the schema", () => {
    expect([...body.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)"/g)].map((m) => m[1]).sort()).toEqual(["CallerRateCounter", "WaitlistSignup"]);
    const table = /CREATE TABLE IF NOT EXISTS "WaitlistSignup" \(([\s\S]*?)\n\);/.exec(body)![1];
    expect([...table.matchAll(/^\s+"(\w+)" /gm)].map((m) => m[1]).sort()).toEqual([...columns].sort());
  });

  it("only adds and can run twice: nothing existing is altered, dropped or rewritten, every create is guarded, the address is unique", () => {
    expect(body).not.toMatch(/\b(DROP|RENAME|ALTER|UPDATE|DELETE|TRUNCATE)\b/i);
    expect(body).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
    expect(body).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS "WaitlistSignup_email_key" ON "WaitlistSignup"\("email"\)/);
  });
});
