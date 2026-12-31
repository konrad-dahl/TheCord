// The metadata the pages share (docs/public-site-language.md, "Metadata"): title, description, the canonical address,
// the page in both languages and the Open Graph card.
import type { Metadata } from "next";
import { dictionary, type Lang } from "../i18n/dictionary";
import { routes, type RouteKey } from "./routes";

const OG_LOCALE = { en: "en_GB", sv: "sv_SE" } as const;

type Meta = { title: string; description: string };

/** What a shared link shows: the title, the description and the picture of its language (public/shots, 1200 by 630). */
export function shareCard(lang: Lang, meta: Meta): Pick<Metadata, "openGraph" | "twitter"> {
  const picture = { url: `/shots/share-${lang}.png`, width: 1200, height: 630, type: "image/png", alt: dictionary[lang].meta.picture };
  return {
    openGraph: { title: meta.title, description: meta.description, type: "website", locale: OG_LOCALE[lang], images: [picture] },
    twitter: { card: "summary_large_image" },
  };
}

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
    ...shareCard(lang, meta),
  };
}

/** The pages behind the sign-in (servers, a server, settings, invite): search engines leave them out. */
export const appPageMetadata: Metadata = { robots: { index: false, follow: false } };
