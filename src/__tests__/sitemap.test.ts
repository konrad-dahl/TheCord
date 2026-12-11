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
    expect(entries.map((e) => e.url).sort()).toEqual([SITE, `${SITE}/en`].sort());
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
