"use client";

import { useClerk } from "@clerk/nextjs";
import { DEMO_SIGNED_OUT, isDemoAuth } from "@/lib/auth-mode";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/** Clerk's sign-out, back to the page the person was on (which shows the sign-in to someone who is signed out). */
function ClerkSignOut() {
  const { signOut } = useClerk();
  const { t } = useI18n();
  return (
    <button type="button" className="btn btn-ghost" onClick={() => signOut({ redirectUrl: window.location.pathname })}>
      {t.termsGate.signOut}
    </button>
  );
}

/** The demo login has no session to end: signing out is the demo_user cookie's "signed out" value. */
function DemoSignOut() {
  const { lang, t } = useI18n();
  return (
    <button
      type="button"
      className="btn btn-ghost"
      onClick={() => {
        document.cookie = `demo_user=${DEMO_SIGNED_OUT}; path=/; SameSite=Lax`;
        window.location.href = pathTo(lang, "home");
      }}
    >
      {t.termsGate.signOut}
    </button>
  );
}

export default function SignOutButton() {
  return isDemoAuth ? <DemoSignOut /> : <ClerkSignOut />;
}
