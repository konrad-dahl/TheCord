// Every page of TheCord in both languages, in one file: Swedish at the root, English under /en. The language switch, the
// sitemap, the alternate links and every link inside the app read the paths from here. The template is
// docs/public-site-language.md in the shared documentation.
import type { Lang } from "../i18n/dictionary";

export const SITE = "https://thecord.konradsystems.se"; // the site's public address, no trailing slash

// One key per page, full paths as values. A [name] segment is a dynamic one, filled by pathTo.
// The Swedish paths are the addresses the app has always had at the root (shared invite links and bookmarks keep
// working); the English pages sit under /en with the same slugs. `about` is the one page whose slug differs
// (/om and /en/about): it shows the start page's explanation to a person who is signed in and whose home is the app.
// The privacy policy, the terms, the community guidelines, the report page and the accessibility statement have a slug of
// their own in each language (/integritet and /en/privacy, /villkor and /en/terms, /riktlinjer and /en/guidelines,
// /rapportera and /en/report, /tillganglighet and /en/accessibility). The notice-and-action page, where a person tells us of
// illegal content and says what happens next, is /anmalan and /en/notice. The licence texts of the code and typefaces that are
// sent to a browser are listed on /licenser and /en/licences.
// The sign-in page (/logga-in and /en/sign-in) is where a visitor's Sign in button leads: it is one of the two kinds of page that
// mount Clerk for a person with no session (src/site/clerk-scope.ts), so the public pages load no Clerk script.
// An invite's secret is in the fragment of the address (/invite#<secret>) and never in a path: a browser does not send a
// fragment to a server, so an access log holds none of it. `inviteLegacy` is the first kind of link, /invite/<code>, which still
// works for one release and sends the visitor on to the new form.
// A server's address shows its first channel; a channel has its own address under the server's (/servers/<id>/<channelId>).
// Direct messages have a slug of their own in each language: the list is /meddelanden and /en/messages, and one
// conversation sits under it (/meddelanden/<id> and /en/messages/<id>).
// A server's settings (its moderation log) sit under the server with the slug settings in both languages. The key comes
// before `channel` in the list below, because matchRoute reads the keys in order and a channel's pattern matches any word.
// A server's reports (the queue its owner and moderators read) sit under it the same way, with the slug reports in both
// languages and a place before `channel` too. The reports outside any server (direct messages) have a page of their own
// for the site's owner, /rapporter and /en/reports.
const en = {
  home: "/en",
  about: "/en/about",
  servers: "/en/servers",
  server: "/en/servers/[id]",
  serverSettings: "/en/servers/[id]/settings",
  serverReports: "/en/servers/[id]/reports",
  channel: "/en/servers/[id]/[channelId]",
  messages: "/en/messages",
  conversation: "/en/messages/[id]",
  settings: "/en/settings",
  siteReports: "/en/reports",
  invite: "/en/invite",
  inviteLegacy: "/en/invite/[code]",
  demo: "/en/demo",
  signIn: "/en/sign-in",
  privacy: "/en/privacy",
  terms: "/en/terms",
  guidelines: "/en/guidelines",
  report: "/en/report",
  accessibility: "/en/accessibility",
  notice: "/en/notice",
  codeCheck: "/en/code-check",
  licences: "/en/licences",
} as const;

export type RouteKey = keyof typeof en;

// Annotated with the English keys: a page missing in Swedish is a compile error.
const sv: Record<RouteKey, string> = {
  home: "/",
  about: "/om",
  servers: "/servers",
  server: "/servers/[id]",
  serverSettings: "/servers/[id]/settings",
  serverReports: "/servers/[id]/reports",
  channel: "/servers/[id]/[channelId]",
  messages: "/meddelanden",
  conversation: "/meddelanden/[id]",
  settings: "/settings",
  siteReports: "/rapporter",
  invite: "/invite",
  inviteLegacy: "/invite/[code]",
  demo: "/demo",
  signIn: "/logga-in",
  privacy: "/integritet",
  terms: "/villkor",
  guidelines: "/riktlinjer",
  report: "/rapportera",
  accessibility: "/tillganglighet",
  notice: "/anmalan",
  codeCheck: "/kodkontroll",
  licences: "/licenser",
};

export const routes = { en, sv };

type Pair = { en?: string; sv?: string };

// The pages the sitemap and the alternate links list: the public ones. The app pages (servers, a server, settings,
// invite, a channel, the messages and a conversation) sit behind the sign-in and carry noindex; /demo is a redirect and holds no content; `about` repeats the
// home page's text and names the home page as its canonical address, so the home page stands for both. The privacy
// policy, the terms, the guidelines, the report page, the notice-and-action page, the accessibility statement and the licences page are public pages of their own.
export const pages: Pair[] = [
  { en: en.home, sv: sv.home },
  { en: en.privacy, sv: sv.privacy },
  { en: en.terms, sv: sv.terms },
  { en: en.guidelines, sv: sv.guidelines },
  { en: en.report, sv: sv.report },
  { en: en.accessibility, sv: sv.accessibility },
  { en: en.notice, sv: sv.notice },
  { en: en.codeCheck, sv: sv.codeCheck },
  { en: en.licences, sv: sv.licences },
];

type Params = {
  server: { id: string };
  serverSettings: { id: string };
  serverReports: { id: string };
  channel: { id: string; channelId: string };
  conversation: { id: string };
  inviteLegacy: { code: string };
};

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
