"use client";

import { useClerk } from "@clerk/nextjs";
import { DEMO_SIGNED_OUT, isDemoAuth } from "@/lib/auth-mode";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import { clearDrafts } from "@/components/chat/draftStore";

/** Clerk's sign-out, back to the page the person was on (which shows the sign-in to someone who is signed out). The drafts in this browser go first. */
function ClerkSignOut() {
  const { signOut } = useClerk();
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="btn btn-ghost"
      onClick={() => {
        clearDrafts();
        void signOut({ redirectUrl: window.location.pathname });
      }}
    >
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
        clearDrafts();
        document.cookie = `demo_user=${DEMO_SIGNED_OUT}; path=/; SameSite=Lax`;
        window.location.href = pathTo(lang, "home");
      }}
    >
      {t.termsGate.signOut}
    </button>
  );
}

export default function SignOutButton() {
  // The NODE_ENV test is written here as well as inside isDemoAuth: the bundler folds it where it stands, and does not follow an
  // imported constant, so only this form takes DemoSignOut out of a production build
  return process.env.NODE_ENV !== "production" && isDemoAuth ? <DemoSignOut /> : <ClerkSignOut />;
}
