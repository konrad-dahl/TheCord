// The robots file. Every page may be read, which is what no rule says: the ones that should not be listed say noindex
// themselves (src/site/seo.ts), and a crawler only sees that on a page it is allowed to fetch. /api answers data, not pages.
import type { MetadataRoute } from "next";
import { SITE } from "@/site/routes";

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/api/" }, sitemap: `${SITE}/sitemap.xml` };
}
