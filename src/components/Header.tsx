import type { User } from "@prisma/client";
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

export default function Header({ lang, user }: { lang: Lang; user: User | null }) {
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
          {(user || demo || !isBetaClosed() || betaExempt()) && (
            <AccountControl signInLabel={t.header.signIn} afterSignInUrl={pathTo(lang, "servers")} demo={demo} />
          )}
        </div>
      </div>
    </header>
  );
}
