// The page frame both language layouts render: <html lang>, the providers, the header and the footer. A root layout
// renders its own <html>, so `lang` differs per route group; the layouts stay three lines each and a change to the
// frame is made once (docs/public-site-language.md, "Route groups").
import "@konrad-dahl/clerk-kit/account.css";
import "@/styles/theme.scss";
import { headers } from "next/headers";
import { ClerkProvider } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { svSE } from "@clerk/localizations";
import { accountAppearance } from "@konrad-dahl/clerk-kit/account";
import { withSwedishGaps } from "@konrad-dahl/clerk-kit/localization";
import Header from "@/components/Header";
import SiteFrame from "./SiteFrame";
import ClearDraftsWhenSignedOut from "@/components/auth/ClearDraftsWhenSignedOut";
import ClearDraftsWithoutClerk from "@/components/auth/ClearDraftsWithoutClerk";
import { ClerkMountedProvider } from "@/contexts/ClerkMountedContext";
import { appAuth } from "@/lib/auth";
import { isDemoAuth } from "@/lib/auth-mode";
import { mountsClerk } from "@/site/clerk-scope";
import { PATH_HEADER } from "@/site/request-path";
import { pathTo } from "@/site/routes";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import { fontClasses } from "./fonts";
import { themeOf } from "./theme";

/**
 * Whether this request gets Clerk's provider: a request that carries a session (a signed-in person, or one Clerk signed in and
 * the app refused, who needs Clerk's sign-out), and the pages where a person signs in (src/site/clerk-scope.ts). Every other
 * request, a visitor reading a public page, loads no Clerk script. The demo login has no Clerk at all.
 */
async function clerkFor(): Promise<boolean> {
  // The request's headers come first: they make the page dynamic, so `next build` never prerenders it and never asks for the
  // runtime configuration that appAuth.mode reads
  const path = (await headers()).get(PATH_HEADER) ?? "";
  if (isDemoAuth || appAuth.mode === "demo") return false;
  const hasSession = Boolean((await auth()).userId);
  return mountsClerk({ hasSession, path });
}

export default async function AppShell({ lang, children }: { lang: Lang; children: React.ReactNode }) {
  const withClerk = await clerkFor();
  const theme = themeOf((await headers()).get("cookie"));
  const page = (
    <SiteFrame lang={lang} header={(user) => <Header lang={lang} user={user} clerk={withClerk} />}>
      {children}
    </SiteFrame>
  );

  return (
    // ThemeChoice changes the attribute in the browser, so React is told to leave a difference on this element alone
    <html lang={lang} className={fontClasses} data-theme={theme ?? undefined} suppressHydrationWarning>
      <body className="layout-body">
        <I18nProvider lang={lang}>
          {isDemoAuth || appAuth.mode === "demo" ? (
            page
          ) : !withClerk ? (
            // A visitor on a public page: no provider, so no Clerk script. The sign-in is a link to the sign-in page.
            <>
              <ClearDraftsWithoutClerk />
              {page}
            </>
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
              <ClerkMountedProvider value>
                <ClearDraftsWhenSignedOut />
                {page}
              </ClerkMountedProvider>
            </ClerkProvider>
          )}
        </I18nProvider>
      </body>
    </html>
  );
}
