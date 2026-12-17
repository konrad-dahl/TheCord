"use client";

import { useEffect, useRef } from "react";
import { useAuth, useClerk } from "@clerk/nextjs";
import LoginButton from "@/components/auth/LoginButton";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/**
 * The sign-in page's body: Clerk's sign-in box opens by itself as soon as Clerk has loaded, and the button stays for a person
 * who closes it. Rendered inside Clerk's provider only (the page frame mounts it for this page), so it is the one place that
 * opens the box without a press.
 */
export default function SignInStart() {
  const { lang } = useI18n();
  const { isLoaded } = useAuth();
  const clerk = useClerk();
  const opened = useRef(false);
  useEffect(() => {
    if (!isLoaded || opened.current) return;
    opened.current = true;
    clerk.openSignIn({ forceRedirectUrl: pathTo(lang, "servers") });
  }, [isLoaded, clerk, lang]);
  return <LoginButton />;
}
