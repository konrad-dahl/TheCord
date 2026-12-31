// The canonical address, the alternates and the Open Graph locale of a page.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { routes } from "@/site/routes";
import { appPageMetadata, pageMetadata } from "@/site/seo";

const meta = { title: "T", description: "D" };

describe("pageMetadata", () => {
  it("sets the canonical to the page's own address in each language", () => {
    expect(pageMetadata("en", "home", meta).alternates?.canonical).toBe(routes.en.home);
    expect(pageMetadata("sv", "home", meta).alternates?.canonical).toBe(routes.sv.home);
  });
  it("lists both languages and x-default (Swedish) on every page", () => {
    expect(pageMetadata("en", "home", meta).alternates?.languages).toEqual({
      "en-GB": routes.en.home,
      "sv-SE": routes.sv.home,
      "x-default": routes.sv.home,
    });
  });
  it("takes the Open Graph locale from the language", () => {
    expect(pageMetadata("en", "home", meta).openGraph).toMatchObject({ locale: "en_GB" });
    expect(pageMetadata("sv", "home", meta).openGraph).toMatchObject({ locale: "sv_SE" });
  });
  it("shows a picture of the language's own that is in the repository, at the size it says", () => {
    for (const lang of ["en", "sv"] as const) {
      const card = pageMetadata(lang, "home", meta);
      const [picture] = card.openGraph?.images as { url: string; width: number; height: number; alt: string }[];
      const file = readFileSync(`public${picture.url}`);
      expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([picture.width, picture.height]);
      expect(picture.url).toContain(lang);
      expect(picture.alt).toBeTruthy();
      expect(card.twitter).toMatchObject({ card: "summary_large_image" });
    }
  });
  it("accepts both addresses of a page that routes.ts does not list", () => {
    expect(pageMetadata("sv", { en: "/en/x", sv: "/x" }, meta).alternates?.canonical).toBe("/x");
  });
});

describe("appPageMetadata", () => {
  it("keeps the pages behind the sign-in out of search engines", () => {
    expect(appPageMetadata.robots).toEqual({ index: false, follow: false });
  });
});
