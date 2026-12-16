// The page frame both language layouts render: <html lang>, the providers, the header and the footer. A root layout
// renders its own <html>, so `lang` differs per route group; the layouts stay three lines each and a change to the
// frame is made once (docs/public-site-language.md, "Route groups").
import "@konrad-dahl/clerk-kit/account.css";
import "@/styles/theme.scss";
import { ClerkProvider } from "@clerk/nextjs";
import { svSE } from "@clerk/localizations";
import { accountAppearance } from "@konrad-dahl/clerk-kit/account";
import { withSwedishGaps } from "@konrad-dahl/clerk-kit/localization";
import Header from "@/components/Header";
import SiteFrame from "./SiteFrame";
import ClearDraftsWhenSignedOut from "@/components/auth/ClearDraftsWhenSignedOut";
import { isDemoAuth } from "@/lib/auth-mode";
import { pathTo } from "@/site/routes";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import { fontClasses } from "./fonts";

export default async function AppShell({ lang, children }: { lang: Lang; children: React.ReactNode }) {
  const page = (
    <SiteFrame lang={lang} header={(user) => <Header lang={lang} user={user} />}>
      {children}
    </SiteFrame>
  );

  return (
    <html lang={lang} className={fontClasses}>
      <body className="layout-body">
        <I18nProvider lang={lang}>
          {isDemoAuth ? (
            page
          ) : (
            // Clerk's widgets (sign-in modal, account menu) read English unless the provider gets a localization; Clerk's
            // Swedish package leaves some strings in English (the sign-in heading, the verification step), which the kit fills.
            <ClerkProvider
              appearance={accountAppearance()}
              localization={lang === "sv" ? withSwedishGaps(svSE) : undefined}
              // Without these Clerk returns a Google sign-in to the application's home, konradsystems.se, and not to TheCord.
              signInFallbackRedirectUrl={pathTo(lang, "servers")}
              signUpFallbackRedirectUrl={pathTo(lang, "servers")}
            >
              <ClearDraftsWhenSignedOut />
              {page}
            </ClerkProvider>
          )}
        </I18nProvider>
      </body>
    </html>
  );
}
