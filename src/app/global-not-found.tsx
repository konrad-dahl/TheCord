// The 404 page for an address that matches no route. Next renders it with status 404 and sends the finished HTML, which a
// notFound() thrown from a page inside a layout does not get (that answer is Next's empty error shell, drawn only by
// script). It sits above both root layouts, so it picks the language from the address (the proxy puts the pathname in
// PATH_HEADER) and draws the site frame itself: <html lang>, header and footer, with the 404 text in that language alone.
// An address under /api has no page to go back to, so it gets the bilingual page without the frame. Needs
// `experimental.globalNotFound` in next.config.ts.
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@/styles/theme.scss";
import AppShell from "@/site/AppShell";
import NotFound from "@/site/NotFound";
import { fontClasses } from "@/site/fonts";
import { PATH_HEADER } from "@/site/request-path";
import { langOf, routes, SITE } from "@/site/routes";
import { themeOf, viewportFor } from "@/site/theme";
import { dictionary } from "@/i18n/dictionary";

export async function generateViewport(): Promise<Viewport> {
  return viewportFor(themeOf((await headers()).get("cookie")));
}

const isApi = (path: string) => path === "/api" || path.startsWith("/api/");

async function requestPath() {
  return (await headers()).get(PATH_HEADER) ?? routes.sv.home;
}

export async function generateMetadata(): Promise<Metadata> {
  const path = await requestPath();
  const title = isApi(path)
    ? `${dictionary.en.notFound.title} · ${dictionary.sv.notFound.title}`
    : `${dictionary[langOf(path)].notFound.title} · TheCord`;
  return { metadataBase: new URL(SITE), title, robots: { index: false } };
}

export default async function GlobalNotFound() {
  const path = await requestPath();
  if (isApi(path)) {
    return (
      <html lang="en" className={fontClasses} data-theme={themeOf((await headers()).get("cookie")) ?? undefined}>
        <body className="layout-body">
          <main className="layout-main">
            <NotFound />
          </main>
        </body>
      </html>
    );
  }
  const lang = langOf(path);
  return (
    <AppShell lang={lang}>
      <NotFound only={lang} />
    </AppShell>
  );
}
