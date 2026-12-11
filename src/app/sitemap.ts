// Every public page in both languages, each entry naming its counterpart.
import type { MetadataRoute } from "next";
import { pages, routes, SITE } from "@/site/routes";

// The root is written without a trailing slash, the way the pages themselves declare it as their canonical address.
const abs = (path: string) => (path === routes.sv.home ? SITE : `${SITE}${path}`);

export default function sitemap(): MetadataRoute.Sitemap {
  return pages.flatMap((p) => {
    const languages: Record<string, string> = {};
    if (p.en) languages["en-GB"] = abs(p.en);
    if (p.sv) languages["sv-SE"] = abs(p.sv);
    // Swedish is the default language, so a visitor whose language matches neither gets the Swedish page.
    if (p.sv) languages["x-default"] = abs(p.sv);
    return [p.en, p.sv]
      .filter((u): u is string => Boolean(u))
      .map((u) => ({
        url: abs(u),
        changeFrequency: "monthly" as const,
        priority: u === routes.sv.home || u === routes.en.home ? 1 : 0.8,
        alternates: { languages },
      }));
  });
}
