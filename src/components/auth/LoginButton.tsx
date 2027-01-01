'use client';

import { SignInButton } from "@clerk/nextjs";
import { isDemoAuth } from "@/lib/auth-mode";
import { useClerkMounted } from "@/contexts/ClerkMountedContext";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

export default function LoginButton() {
  const { lang, t } = useI18n();
  const servers = pathTo(lang, "servers");
  const clerk = useClerkMounted();

  // The demo sign-in is /demo, a route handler that sets the demo cookie and leads on to the app: a plain link, so the
  // browser loads it as a document and the new cookie is read from the first request.
  if (process.env.NODE_ENV !== "production" && isDemoAuth) {
    return (
      <a href={pathTo(lang, "demo")} className="btn">
        {t.landing.openDemo}
      </a>
    );
  }

  // A page with no Clerk (a visitor on the start page) leads to the sign-in page, which has it. A plain link, so the browser
  // asks the server for that page afresh: a client-side move keeps the frame this page was drawn in, and the frame has no Clerk.
  if (!clerk) {
    return (
      <a href={pathTo(lang, "signIn")} className="btn btn-signin">
        {t.landing.start}
      </a>
    );
  }

  return (
    <SignInButton mode="modal" forceRedirectUrl={servers}>
      <button className="btn btn-signin">
        {t.landing.start}
      </button>
    </SignInButton>
  );
}
