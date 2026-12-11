// The metadata the pages share (docs/public-site-language.md, "Metadata"): title, description, the canonical address,
// the page in both languages and the Open Graph card.
import type { Metadata } from "next";
import type { Lang } from "../i18n/dictionary";
import { routes, type RouteKey } from "./routes";

const OG_LOCALE = { en: "en_GB", sv: "sv_SE" } as const;

type Meta = { title: string; description: string };

/**
 * The metadata of a public page: the canonical address of the page in its own language, both languages as
 * alternates, and Swedish as x-default (a visitor whose language matches neither gets Swedish).
 */
export function pageMetadata(lang: Lang, target: RouteKey | { en: string; sv: string }, meta: Meta): Metadata {
  const at = typeof target === "string" ? { en: routes.en[target], sv: routes.sv[target] } : target;
  return {
    title: meta.title,
    description: meta.description,
    alternates: { canonical: at[lang], languages: { "en-GB": at.en, "sv-SE": at.sv, "x-default": at.sv } },
    openGraph: { title: meta.title, description: meta.description, type: "website", locale: OG_LOCALE[lang] },
    twitter: { card: "summary" },
  };
}

/** The pages behind the sign-in (servers, a server, settings, invite): search engines leave them out. */
export const appPageMetadata: Metadata = { robots: { index: false, follow: false } };
