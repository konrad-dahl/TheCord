import { headers } from "next/headers";
import { getSessionState, isRefusedSignIn } from "@/lib/auth";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { isBetaClosed, betaExempt } from "@/lib/beta";
import Landing from "@/site/pages/Landing";
import type { Lang } from "@/i18n/dictionary";

/** The start page's explanation, for a person whose home is the app: who may do what, how it works, where it runs. */
export default async function AboutPage({ lang }: { lang: Lang }) {
  const { user, betaClosed, turnedAway } = await getSessionState(await headers());
  const refused = betaClosed ? false : await isRefusedSignIn(user);

  return <Landing lang={lang} signedIn={Boolean(user)} refused={refused} closed={isBetaClosed() && !betaExempt()} turnedAway={betaClosed} hasData={Boolean(turnedAway)} encrypted={e2eeEnabled()} />;
}
