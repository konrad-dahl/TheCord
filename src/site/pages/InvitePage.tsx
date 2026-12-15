import { headers } from "next/headers";
import { getAuthenticatedUser } from "@/lib/auth";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import InviteRedeem from "@/components/invite/InviteRedeem";
import InviteSignIn from "@/components/invite/InviteSignIn";
import type { Lang } from "@/i18n/dictionary";

/**
 * The page behind an invite link, /invite#<secret>. The secret is in the fragment, so the server never sees it: this page knows
 * only who is asking, and the card that reads the secret and says what it leads to is a client component (InviteRedeem). A
 * visitor who is not signed in is offered the sign-in, which brings them back to the same address, fragment and all.
 * Loading it joins nobody: a person is added only by the button on the card, a POST to /api/servers/join.
 */
export default async function InvitePage({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) return <InviteSignIn />;

  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;
  return <InviteRedeem />;
}
