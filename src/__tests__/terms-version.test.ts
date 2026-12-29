// @vitest-environment node
// The terms version: one constant that moves with the date the terms show as their effective date, the helper the gate
// asks, and the demo data that has to match it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { E2EE_TERMS_VERSION, hasAcceptedTerms, MINIMUM_AGE, TERMS_VERSION } from "@/lib/terms";

const langs: Lang[] = ["en", "sv"];
const dateIn = (text: string) => text.match(/\d{4}-\d{2}-\d{2}/)?.[0];

describe("TERMS_VERSION", () => {
  it("is a date", () => {
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it.each(langs)("equals the date the %s terms apply from", (lang) => {
    expect(dateIn(dictionary[lang].terms.applies)).toBe(TERMS_VERSION);
  });

  it.each(langs)("is older than the date the %s privacy policy applies from, which moved without asking anyone again", (lang) => {
    expect(dateIn(dictionary[lang].privacy.applies)).toBe("2026-12-28");
  });

  it.each(langs)("equals the date every other %s legal page applies from, so one date holds for those", (lang) => {
    for (const key of ["guidelines", "report", "notice"] as const) {
      expect(dateIn(dictionary[lang][key].applies), key).toBe(TERMS_VERSION);
    }
  });

  it.each(langs)("is older than the date the %s accessibility statement applies from, which moves with what the site does", (lang) => {
    expect(dateIn(dictionary[lang].accessibility.applies)).toBe("2026-12-29");
  });

  it("is 2026-12-17, and the encrypted service's version is the day after, so turning the switch on asks again", () => {
    expect(TERMS_VERSION).toBe("2026-12-17");
    expect(E2EE_TERMS_VERSION).toBe("2026-12-18");
  });

  it("matches the minimum age the terms and the acceptance screen name", () => {
    expect(MINIMUM_AGE).toBe(13);
    for (const lang of langs) {
      expect(JSON.stringify(dictionary[lang].terms)).toContain("13");
      expect(dictionary[lang].termsGate.age).toContain(String(MINIMUM_AGE));
    }
  });
});

describe("hasAcceptedTerms", () => {
  it("accepts the current version", () => {
    expect(hasAcceptedTerms({ termsVersion: TERMS_VERSION })).toBe(true);
  });

  it("refuses a person who never accepted", () => {
    expect(hasAcceptedTerms({ termsVersion: null })).toBe(false);
  });

  it("refuses an older version, so a changed version asks again", () => {
    expect(hasAcceptedTerms({ termsVersion: "2026-12-01" })).toBe(false);
  });
});

describe("the demo data", () => {
  const seed = readFileSync(join(process.cwd(), "prisma/preview-seed.sql"), "utf8");
  const users = seed.slice(seed.indexOf('INSERT INTO "User"'), seed.indexOf('INSERT INTO "Server"'));
  const rows = users.split("\n").filter((line) => line.includes("@localhost.local"));

  it("has seven users", () => {
    expect(rows).toHaveLength(7);
  });

  it("has one user with an older version, one with none, and the rest on the current version", () => {
    const named = (name: string) => rows.find((row) => row.includes(`'mock-${name}'`)) ?? "";
    expect(named("eun")).toContain("'2026-12-01'");
    expect(named("frida")).toContain("NULL, NULL");
    const current = rows.filter((row) => row.includes(`'${TERMS_VERSION}'`));
    expect(current).toHaveLength(5);
  });
});
