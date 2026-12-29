// Every sitemap entry carries the same three alternates.
import { describe, expect, it } from "vitest";
import { pages, SITE } from "@/site/routes";
import sitemap from "@/app/sitemap";

describe("sitemap", () => {
  const entries = sitemap();

  it("has one entry per address of every listed page", () => {
    expect(entries.length).toBe(pages.reduce((n, p) => n + Number(Boolean(p.en)) + Number(Boolean(p.sv)), 0));
  });
  it("lists the Swedish home page at the root and the English one under /en", () => {
    expect(entries.map((e) => e.url)).toContain(SITE);
    expect(entries.map((e) => e.url)).toContain(`${SITE}/en`);
  });
  it("lists the legal and help pages in both languages, each naming the other", () => {
    const pairs = [
      ["/integritet", "/en/privacy"],
      ["/villkor", "/en/terms"],
      ["/riktlinjer", "/en/guidelines"],
      ["/rapportera", "/en/report"],
      ["/tillganglighet", "/en/accessibility"],
      ["/anmalan", "/en/notice"],
      ["/kodkontroll", "/en/code-check"],
      ["/licenser", "/en/licences"],
    ];
    expect(entries.map((e) => e.url).sort()).toEqual([SITE, `${SITE}/en`, ...pairs.flatMap(([sv, en]) => [`${SITE}${sv}`, `${SITE}${en}`])].sort());
    for (const [sv, en] of pairs) {
      for (const url of [`${SITE}${sv}`, `${SITE}${en}`]) {
        const entry = entries.find((e) => e.url === url);
        expect(entry?.alternates?.languages).toEqual({
          "en-GB": `${SITE}${en}`,
          "sv-SE": `${SITE}${sv}`,
          "x-default": `${SITE}${sv}`,
        });
      }
    }
  });
  it("gives every entry the en-GB, sv-SE and x-default alternates", () => {
    for (const e of entries) {
      expect(Object.keys(e.alternates?.languages ?? {}).sort()).toEqual(["en-GB", "sv-SE", "x-default"]);
    }
  });
  it("writes the Swedish home page without a trailing slash and makes it the x-default", () => {
    const home = entries.find((e) => e.url === SITE);
    expect(home).toBeDefined();
    expect(home?.alternates?.languages?.["x-default"]).toBe(SITE);
  });
  it("leaves the pages behind the sign-in out", () => {
    for (const e of entries) expect(e.url).not.toMatch(/servers|settings|invite|demo/);
  });
});
