import { headers } from "next/headers";
import { getSessionState } from "@/lib/auth";
import { betaExempt, isBetaClosed } from "@/lib/beta";
import BetaClosedScreen from "@/site/pages/BetaClosedScreen";
import SuspendedScreen from "@/site/pages/SuspendedScreen";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import InviteRedeem from "@/components/invite/InviteRedeem";
import InviteSignIn from "@/components/invite/InviteSignIn";
import type { Lang } from "@/i18n/dictionary";

/**
 * The page behind an invite link, /invite#<secret>. The secret is in the fragment, so the server never sees it: this page knows
 * only who is asking, and the card that reads the secret and says what it leads to is a client component (InviteRedeem). A
 * visitor who is not signed in is offered the sign-in, which brings them back to this page; the fragment waits in their tab (src/lib/invite-return.ts).
 * Loading it joins nobody: a person is added only by the button on the card, a POST to /api/servers/join.
 */
export default async function InvitePage({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const { user, betaClosed, turnedAway, suspended } = await getSessionState(headersList);

  if (suspended) return <SuspendedScreen lang={lang} user={suspended} hasData={Boolean(turnedAway)} />;
  // A person Clerk signed in who is not a tester (BETA_CLOSED, src/lib/beta.ts) gets the plain screen, never the invite
  if (betaClosed) return <BetaClosedScreen lang={lang} hasData={Boolean(turnedAway)} />;
  if (!user) return <InviteSignIn closed={isBetaClosed() && !betaExempt()} />;

  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;
  return <InviteRedeem />;
}
