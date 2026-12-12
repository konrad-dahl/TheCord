import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuthenticatedUser, isRefusedSignIn } from "@/lib/auth";
import Landing from "@/site/pages/Landing";
import type { Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

/**
 * The home page. A person who is signed in is already inside: their home is the servers page, so the home page
 * leads there. Everyone else gets the start page; a refused sign-in (Clerk has a session, the app has no account for
 * it) stays here with its message, because the app pages would send it straight back.
 */
export default async function HomePage({ lang }: { lang: Lang }) {
  const user = await getAuthenticatedUser(await headers());
  if (user) redirect(pathTo(lang, "servers"));

  return <Landing lang={lang} signedIn={false} refused={await isRefusedSignIn(null)} />;
}
