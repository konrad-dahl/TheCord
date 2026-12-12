'use client';

import { useClerk } from "@clerk/nextjs";
import { useI18n } from "@/i18n/I18nProvider";

/** Shown on the home page when Clerk has a session but the app refused to connect it to an account. */
export default function RefusedSignIn() {
  const { signOut } = useClerk();
  const { t } = useI18n();
  return (
    <div className="landing-refused" role="alert">
      <p>{t.landing.refused}</p>
      <button type="button" className="btn" onClick={() => signOut({ redirectUrl: window.location.pathname })}>
        {t.landing.signOut}
      </button>
    </div>
  );
}
