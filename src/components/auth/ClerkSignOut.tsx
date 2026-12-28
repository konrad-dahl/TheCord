"use client";

import { useEffect } from "react";
import { useClerk } from "@clerk/nextjs";
import { useI18n } from "@/i18n/I18nProvider";
import { clearDrafts } from "@/components/chat/draftStore";
import { pathTo } from "@/site/routes";

/**
 * Clerk's sign-out, back to the page the person was on (which shows the sign-in to someone who is signed out). With `now`
 * there is no button: it signs out at once and goes to the start page. The drafts in this browser go first. It is its own
 * file, loaded on request, so a page that never renders it (every page of the chat origin) never fetches the code that
 * imports Clerk.
 */
export default function ClerkSignOut({ now = false }: { now?: boolean }) {
  const { signOut } = useClerk();
  const { lang, t } = useI18n();
  useEffect(() => {
    if (!now) return;
    clearDrafts();
    const home = pathTo(lang, "home");
    // The route has ended the session already, so a sign-out Clerk refuses still leaves the page
    void Promise.resolve(signOut({ redirectUrl: home })).catch(() => window.location.assign(home));
  }, [now, lang, signOut]);
  if (now) return null;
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
