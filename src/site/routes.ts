// Every page of TheCord in both languages, in one file: Swedish at the root, English under /en. The language switch, the
// sitemap, the alternate links and every link inside the app read the paths from here. The template is
// docs/public-site-language.md in the shared documentation.
import type { Lang } from "../i18n/dictionary";

export const SITE = "https://thecord.konradsystems.se"; // the site's public address, no trailing slash

// One key per page, full paths as values. A [name] segment is a dynamic one, filled by pathTo.
// The Swedish paths are the addresses the app has always had at the root (shared invite links and bookmarks keep
// working); the English pages sit under /en with the same slugs. `about` is the one page whose slug differs
// (/om and /en/about): it shows the start page's explanation to a person who is signed in and whose home is the app.
// The privacy policy and the terms have a slug of their own in each language (/integritet and /en/privacy, /villkor and /en/terms).
const en = {
  home: "/en",
  about: "/en/about",
  servers: "/en/servers",
  server: "/en/servers/[id]",
  settings: "/en/settings",
  invite: "/en/invite/[code]",
  demo: "/en/demo",
  privacy: "/en/privacy",
  terms: "/en/terms",
} as const;

export type RouteKey = keyof typeof en;

// Annotated with the English keys: a page missing in Swedish is a compile error.
const sv: Record<RouteKey, string> = {
  home: "/",
  about: "/om",
  servers: "/servers",
  server: "/servers/[id]",
  settings: "/settings",
  invite: "/invite/[code]",
  demo: "/demo",
  privacy: "/integritet",
  terms: "/villkor",
};

export const routes = { en, sv };

type Pair = { en?: string; sv?: string };

// The pages the sitemap and the alternate links list: the public ones. The app pages (servers, a server, settings,
// invite) sit behind the sign-in and carry noindex; /demo is a redirect and holds no content; `about` repeats the
// home page's text and names the home page as its canonical address, so the home page stands for both. The privacy
// policy and the terms are public pages of their own.
export const pages: Pair[] = [
  { en: en.home, sv: sv.home },
  { en: en.privacy, sv: sv.privacy },
  { en: en.terms, sv: sv.terms },
];

type Params = { server: { id: string }; invite: { code: string } };

const ROUTE_KEYS = Object.keys(en) as RouteKey[];

const SEGMENT = /^\[(\w+)\]$/;

function fill(pattern: string, params: Record<string, string>) {
  return pattern
    .split("/")
    .map((segment) => {
      const name = SEGMENT.exec(segment)?.[1];
      return name ? (params[name] ?? "") : segment;
    })
    .join("/");
}

/** The address of a page in a language; a dynamic page takes its values: pathTo("en", "server", { id }). */
export function pathTo<K extends RouteKey>(
  lang: Lang,
  key: K,
  ...args: K extends keyof Params ? [params: Params[K]] : []
): string {
  const params = Object.fromEntries(Object.entries(args[0] ?? {}).map(([name, value]) => [name, encodeURIComponent(String(value))]));
  return fill(routes[lang][key], params);
}

/** The page an address belongs to, with the values of its dynamic segments as they stand in the address. */
export function matchRoute(lang: Lang, path: string): { key: RouteKey; params: Record<string, string> } | null {
  const parts = path.split("/");
  for (const key of ROUTE_KEYS) {
    const pattern = routes[lang][key].split("/");
    if (pattern.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const hit = pattern.every((segment, i) => {
      const name = SEGMENT.exec(segment)?.[1];
      if (!name) return segment === parts[i];
      if (!parts[i]) return false;
      params[name] = parts[i];
      return true;
    });
    if (hit) return { key, params };
  }
  return null;
}

/** The language an address belongs to: Swedish is the default and lives at the root; English pages live under /en. */
export function langOf(path: string): Lang {
  return path === "/en" || path.startsWith("/en/") ? "en" : "sv";
}

/** The same page in the other language; an address without a counterpart leads to the other language's home page.
 *  The match is exact: paths carry no trailing slash, and a query string or a hash does not survive the switch. */
export function otherLang(lang: Lang, path: string) {
  const other = lang === "en" ? "sv" : "en";
  const hit = matchRoute(lang, path);
  return hit ? fill(routes[other][hit.key], hit.params) : routes[other].home;
}
