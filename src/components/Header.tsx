import type { Account } from "@/lib/address";
import Link from "next/link";
import HeaderNav from "@/components/HeaderNav";
import HeaderProfile from "@/components/HeaderProfile";
import DemoUserSwitcher from "@/components/auth/DemoUserSwitcher";
import { DEMO_SIGNED_OUT, isDemoAuth } from "@/lib/auth-mode";
import { AccountControl } from "@konrad-dahl/clerk-kit/next/account";
import LangSwitch from "@/i18n/LangSwitch";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { betaExempt, isBetaClosed } from "@/lib/beta";

/**
 * `clerk` says that Clerk's provider is mounted around the page (src/site/AppShell.tsx). A visitor on a public page has none
 * and so loads no Clerk script: the header then shows the sign-in as a link to the sign-in page, drawn like the kit's button.
 * A signed-in person always has the provider, so the account menu needs no check.
 */
export default function Header({ lang, user, clerk = false }: { lang: Lang; user: Account | null; clerk?: boolean }) {
  const { t } = getT(lang);
  // Demo builds run without Clerk: the control shows the demo switcher and mounts none of Clerk's parts.
  // The NODE_ENV test stands here as well as inside isDemoAuth: the bundler folds it where it is written and does not follow an
  // imported constant, so only this form takes the switcher out of a production build
  const demo = process.env.NODE_ENV !== "production" && isDemoAuth ? <DemoUserSwitcher current={user ? user.email.split("@")[0] : DEMO_SIGNED_OUT} /> : undefined;

  return (
    <header className="header">
      <div className="header-container">
        <div className="header-nav">
          {/* A signed-in person's home is the app; the start page is for visitors and sits under About. */}
          <Link href={pathTo(lang, user ? "servers" : "home")} className="header-brand">
            TheCord
          </Link>
          {user && <HeaderNav />}
        </div>

        <div className="header-auth">
          <LangSwitch />
          {user && <HeaderProfile lang={lang} user={user} />}
          {/* While the beta is closed the start page holds the only way into Clerk (a small tester link): no sign-in button here */}
          {(user || demo || !isBetaClosed() || betaExempt()) &&
            (user || demo || clerk ? (
              <AccountControl signInLabel={t.header.signIn} afterSignInUrl={pathTo(lang, "servers")} demo={demo} />
            ) : (
              // A plain link: the sign-in page is drawn by a fresh request, which is the one that mounts Clerk there
              <span className="account-control">
                <a className="account-button" href={pathTo(lang, "signIn")}>
                  {t.header.signIn}
                </a>
              </span>
            ))}
        </div>
      </div>
    </header>
  );
}
