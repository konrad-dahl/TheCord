import { headers } from "next/headers";
import { getAuthenticatedUser, isRefusedSignIn } from "@/lib/auth";
import Landing from "@/site/pages/Landing";
import type { Lang } from "@/i18n/dictionary";

/** The start page's explanation, for a person whose home is the app: who may do what, how it works, where it runs. */
export default async function AboutPage({ lang }: { lang: Lang }) {
  const user = await getAuthenticatedUser(await headers());

  return <Landing lang={lang} signedIn={Boolean(user)} refused={await isRefusedSignIn(user)} />;
}
