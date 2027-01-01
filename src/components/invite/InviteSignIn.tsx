"use client";

import { SignInButton } from "@clerk/nextjs";
import { useSyncExternalStore } from "react";
import LoginButton from "@/components/auth/LoginButton";
import Icon from "@/components/Icon";
import BetaBanner from "@/components/beta/BetaBanner";
import WaitlistForm from "@/components/beta/WaitlistForm";
import { useClerkMounted } from "@/contexts/ClerkMountedContext";
import { isDemoAuth } from "@/lib/auth-mode";
import { keepInviteLink } from "@/lib/invite-return";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

const subscribe = () => () => {};

/**
 * What a visitor who is not signed in reads at an invite link. The secret is in the fragment of the address, which the server
 * never sees, and Clerk is not given it either: the button keeps the fragment in this tab (src/lib/invite-return.ts) and Clerk
 * brings the person back to the page's address without it, where InviteRedeem puts it back.
 */
export default function InviteSignIn({ closed = false }: { closed?: boolean }) {
  const { lang, t } = useI18n();
  const here = useSyncExternalStore(subscribe, () => window.location.origin + window.location.pathname + window.location.search, () => undefined);
  // The invite page is one of the pages that mount Clerk for a visitor (src/site/clerk-scope.ts). A client-side move into it from
  // a page with no Clerk keeps that page's frame; the link then loads this address afresh, which has the provider.
  const clerk = useClerkMounted();
  const signIn = (className: string, label: string) =>
    clerk ? (
      <SignInButton mode="modal" forceRedirectUrl={here}>
        <button type="button" className={className} disabled={here === undefined} onClickCapture={keepInviteLink}>
          {label}
        </button>
      </SignInButton>
    ) : (
      <button type="button" className={className} onClick={() => window.location.reload()}>
        {label}
      </button>
    );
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
          signIn("tester-signin", t.landing.beta.testerSignIn)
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
        <h1 className="state-title">{t.invite.signInTitle}</h1>
        <p className="state-text">{t.invite.signInLead}</p>
        {process.env.NODE_ENV !== "production" && isDemoAuth ? (
          <LoginButton />
        ) : (
          signIn("btn", t.landing.start)
        )}
      </div>
    </div>
  );
}
