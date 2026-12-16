"use client";

import { useClerk } from "@clerk/nextjs";
import { useI18n } from "@/i18n/I18nProvider";
import { clearDrafts } from "@/components/chat/draftStore";

/**
 * Clerk's sign-out, back to the page the person was on (which shows the sign-in to someone who is signed out). The drafts in
 * this browser go first. It is its own file, loaded on request, so a page that never renders it (every page of the chat
 * origin) never fetches the code that imports Clerk.
 */
export default function ClerkSignOut() {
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
