"use client";

import { SignInButton } from "@clerk/nextjs";
import { useSyncExternalStore } from "react";
import LoginButton from "@/components/auth/LoginButton";
import Icon from "@/components/Icon";
import BetaBanner from "@/components/beta/BetaBanner";
import WaitlistForm from "@/components/beta/WaitlistForm";
import { isDemoAuth } from "@/lib/auth-mode";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

const subscribe = () => () => {};

/**
 * What a visitor who is not signed in reads at an invite link. The secret is in the fragment of the address, which the server
 * never sees, so the sign-in cannot be sent from the server with a return address (as every other page does): the button
 * takes the whole address, fragment included, from the browser, and Clerk brings the person back to it.
 */
export default function InviteSignIn({ closed = false }: { closed?: boolean }) {
  const { lang, t } = useI18n();
  const here = useSyncExternalStore(subscribe, () => window.location.href, () => undefined);
  // While the beta is closed (src/lib/beta.ts) the invite shows the banner and the newsletter sign-up, and the testers' small link
  if (closed) {
    return (
      <div className="page beta-closed">
        <BetaBanner lang={lang} />
        <WaitlistForm />
        {process.env.NODE_ENV !== "production" && isDemoAuth ? (
          <a href={pathTo(lang, "demo")} className="tester-signin">
            {t.landing.beta.testerSignIn}
          </a>
        ) : (
          <SignInButton mode="modal" forceRedirectUrl={here}>
            <button type="button" className="tester-signin" disabled={here === undefined}>
              {t.landing.beta.testerSignIn}
            </button>
          </SignInButton>
        )}
      </div>
    );
  }
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="users" size={24} />
        </span>
        <p className="state-text">{t.invite.signInLead}</p>
        {process.env.NODE_ENV !== "production" && isDemoAuth ? (
          <LoginButton />
        ) : (
          <SignInButton mode="modal" forceRedirectUrl={here}>
            <button type="button" className="btn" disabled={here === undefined}>
              {t.header.signIn}
            </button>
          </SignInButton>
        )}
      </div>
    </div>
  );
}
