"use client";

import dynamic from "next/dynamic";
import { DEMO_SIGNED_OUT, isDemoAuth } from "@/lib/auth-mode";
import { useI18n } from "@/i18n/I18nProvider";
import { useChatOrigin } from "@/contexts/ChatOriginContext";
import { pathTo } from "@/site/routes";
import { clearDrafts } from "@/components/chat/draftStore";

// Loaded only where it is rendered: the chat origin loads no Clerk code, so nothing there may import it up front
const ClerkSignOut = dynamic(() => import("./ClerkSignOut"));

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

/** The chat origin cannot end a Clerk session (Clerk is not loaded there): the sign-out is on the main origin, where the account menu is. */
function MainOriginSignOut({ main }: { main: string }) {
  const { lang, t } = useI18n();
  return (
    <a
      className="btn btn-ghost"
      href={`${main}${pathTo(lang, "settings")}`}
      onClick={() => clearDrafts()}
    >
      {t.termsGate.signOut}
    </a>
  );
}

export default function SignOutButton() {
  const chat = useChatOrigin();
  if (chat) return <MainOriginSignOut main={chat.main} />;
  // The NODE_ENV test is written here as well as inside isDemoAuth: the bundler folds it where it stands, and does not follow an
  // imported constant, so only this form takes DemoSignOut out of a production build
  return process.env.NODE_ENV !== "production" && isDemoAuth ? <DemoSignOut /> : <ClerkSignOut />;
}
