'use client';

import { SignInButton } from "@clerk/nextjs";
import { isDemoAuth } from "@/lib/auth-mode";
import { useClerkMounted } from "@/contexts/ClerkMountedContext";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/**
 * The only way into Clerk while the beta is closed: a small link on the start page, for the testers. Clerk's sign-in still
 * works for anyone (its settings are shared with other projects and stay as they are, D-0417); TheCord turns a stranger away
 * after it, on every route and page (src/lib/beta.ts).
 */
export default function TesterSignIn({ returnTo }: { returnTo?: string }) {
  const { lang, t } = useI18n();
  const servers = returnTo ?? pathTo(lang, "servers");
  const clerk = useClerkMounted();

  // The demo sign-in is a route that sets the demo cookie: a plain link, as in LoginButton
  if (process.env.NODE_ENV !== "production" && isDemoAuth) {
    return (
      <a href={pathTo(lang, "demo")} className="tester-signin">
        {t.landing.beta.testerSignIn}
      </a>
    );
  }

  // The start page has no Clerk for a visitor: the link leads to the sign-in page, which has it (a plain link, see LoginButton)
  if (!clerk) {
    return (
      <a href={pathTo(lang, "signIn")} className="tester-signin">
        {t.landing.beta.testerSignIn}
      </a>
    );
  }

  return (
    <SignInButton mode="modal" forceRedirectUrl={servers}>
      <button type="button" className="tester-signin">
        {t.landing.beta.testerSignIn}
      </button>
    </SignInButton>
  );
}
