// The fallback 404 page above both root layouts, for a request that reaches no language group at all. An address
// that matches no page is caught before it gets here: `[...slug]` under each language's layout answers notFound(), so the
// 404 is drawn inside the site frame (header and footer) in the language of the address. This page has no language to go
// by, so it shows English first and Swedish below. It bypasses the layouts, so it brings its own styles and fonts. Needs
// `experimental.globalNotFound` in next.config.ts.
import type { Metadata } from "next";
import "@/styles/theme.scss";
import NotFound from "@/site/NotFound";
import { fontClasses } from "@/site/fonts";
import { dictionary } from "@/i18n/dictionary";

export const metadata: Metadata = {
  title: `${dictionary.en.notFound.title} · ${dictionary.sv.notFound.title}`,
  robots: { index: false },
};

export default function GlobalNotFound() {
  return (
    <html lang="en" className={fontClasses}>
      <body className="layout-body">
        <main className="layout-main">
          <NotFound />
        </main>
      </body>
    </html>
  );
}
