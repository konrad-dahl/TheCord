import { headers } from "next/headers";
import { getAuthenticatedUser } from "@/lib/auth";
import Link from "next/link";
import HeaderNav from "@/components/HeaderNav";
import DemoUserSwitcher from "@/components/auth/DemoUserSwitcher";
import { isDemoAuth } from "@/lib/auth-mode";
import { AccountControl } from "@konrad-dahl/clerk-kit/next/account";
import LangSwitch from "@/i18n/LangSwitch";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

export default async function Header({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);
  const { t } = getT(lang);
  // Demo builds run without Clerk: the control shows the demo switcher (or nothing) and mounts none of Clerk's parts.
  const demo = isDemoAuth ? user ? <DemoUserSwitcher current={user.email.split("@")[0]} /> : null : undefined;

  return (
    <header className="header">
      <div className="header-container">
        <div className="header-nav">
          <Link href={pathTo(lang, "home")} className="header-brand">
            TheCord
          </Link>
          {user && <HeaderNav />}
        </div>

        <div className="header-auth">
          <LangSwitch />
          <AccountControl signInLabel={t.header.signIn} afterSignInUrl={pathTo(lang, "servers")} demo={demo} />
        </div>
      </div>
    </header>
  );
}
