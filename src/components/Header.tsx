import { headers } from "next/headers";
import { getAuthenticatedUser } from "@/lib/auth";
import Link from "next/link";
import HeaderNav from "@/components/HeaderNav";
import DemoUserSwitcher from "@/components/auth/DemoUserSwitcher";
import { isDemoAuth } from "@/lib/auth-mode";
import { SignInButton, Show, UserButton } from "@clerk/nextjs";
import LangSwitch from "@/i18n/LangSwitch";
import { getT } from "@/i18n/server";

export default async function Header() {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);
  const { t } = await getT();

  return (
    <header className="header">
      <div className="header-container">
        <div className="header-nav">
          <Link href="/" className="header-brand">
            TheCord
          </Link>
          {user && <HeaderNav />}
        </div>

        <div className="header-auth">
          <LangSwitch />
          {isDemoAuth ? (
            user && <DemoUserSwitcher current={user.email.split("@")[0]} />
          ) : (
            <>
              <Show when="signed-out">
                <SignInButton mode="modal">
                  <button className="btn btn-sm">{t.header.signIn}</button>
                </SignInButton>
              </Show>
              <Show when="signed-in">
                <UserButton />
              </Show>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
