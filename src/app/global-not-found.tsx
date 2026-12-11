// One 404 page above both root layouts, for an address that matches no route: English first, Swedish below.
// It bypasses the layouts, so it brings its own styles and fonts. Needs `experimental.globalNotFound` in next.config.ts.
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
