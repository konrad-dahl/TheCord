import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionState, isRefusedSignIn } from "@/lib/auth";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { isBetaClosed, betaExempt } from "@/lib/beta";
import Landing from "@/site/pages/Landing";
import SuspendedScreen from "@/site/pages/SuspendedScreen";
import type { Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

/**
 * The home page. A person who is signed in is already inside: their home is the servers page, so the home page
 * leads there. Everyone else gets the start page; a refused sign-in (Clerk has a session, the app has no account for
 * it) stays here with its message, because the app pages would send it straight back. Somebody whose account is suspended is sent
 * here from every page of the app and reads why.
 */
export default async function HomePage({ lang }: { lang: Lang }) {
  const { user, betaClosed, turnedAway, suspended } = await getSessionState(await headers());
  if (suspended) return <SuspendedScreen lang={lang} user={suspended} hasData={Boolean(turnedAway)} />;
  if (user) redirect(pathTo(lang, "servers"));

  // While the beta is closed a stranger Clerk signed in is not "refused" for lack of an account: the page says why
  const refused = betaClosed ? false : await isRefusedSignIn(null);
  return <Landing lang={lang} signedIn={false} refused={refused} closed={isBetaClosed() && !betaExempt()} turnedAway={betaClosed} hasData={Boolean(turnedAway)} encrypted={e2eeEnabled()} />;
}
