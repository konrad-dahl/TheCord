import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionState, isRefusedSignIn } from "@/lib/auth";
import { isDemoAuth } from "@/lib/auth-mode";
import SignInStart from "@/components/auth/SignInStart";
import SignInCard from "@/components/auth/SignInCard";
import type { Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

/**
 * Where a visitor's Sign in button leads. The start page and the header load no Clerk script for a visitor, so the sign-in
 * happens here, on a page whose frame mounts Clerk for a person with no session (src/site/clerk-scope.ts). Clerk's sign-in box
 * opens by itself and brings the person to the server list. A person who is already signed in goes straight there, and a
 * Clerk session the app refused goes to the start page, which says so and offers a sign-out, as every other page does.
 * The demo login has no Clerk: its sign-in is on the start page.
 */
export default async function SignInPage({ lang }: { lang: Lang }) {
  if (isDemoAuth) redirect(pathTo(lang, "home"));
  const { user } = await getSessionState(await headers());
  if (user) redirect(pathTo(lang, "servers"));
  if (await isRefusedSignIn(null)) redirect(pathTo(lang, "home"));
  return (
    <SignInCard lang={lang}>
      <SignInStart />
    </SignInCard>
  );
}
