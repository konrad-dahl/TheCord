import type { User } from "@prisma/client";
import { redirect } from "next/navigation";
import SecondFactorGate from "@/components/auth/SecondFactorGate";
import { chatSplit, onChatOrigin, wayInUrl } from "@/lib/chat-origin";
import { wayInJustRan } from "@/lib/chat-session";
import { PATH_HEADER } from "@/site/request-path";
import { getSecondFactorStep } from "@/lib/second-factor/step";
import { factorStatus } from "@/lib/second-factor/store";

/**
 * The second-factor step of every page that acts for a signed-in person. Returns what to show in place of the page
 * (the set-up for a person with no factor, the check for one whose session has not shown it), or null when the session
 * holds a proof and the page goes on. It sits in each page and not in the layout on purpose: a soft navigation fetches
 * the page alone and does not run the layout again, so a check in the layout would not stand in front of it.
 * src/__tests__/second-factor-gate.test.ts fails when a page that reads the signed-in person does not call it.
 *
 * On the chat origin the factor is shown once, on the main origin, and crosses with the ticket (docs/decisions/chat-origin.md).
 * A step that is not "ok" there means the proof has run out or was never given, so the person goes round the way in, which
 * renews it through the main origin: /chat-start, /chat-enter (the second-factor screen of the main origin if it is needed,
 * and back), /chat-session, and this page again. The one case that does not go round is a way in that finished less than a
 * minute ago (`wayInJustRan`): the proof it gave did not hold, and sending the person round again would loop, so the check is
 * shown here, where the verify route works on this origin too.
 */
export async function secondFactorBarrier(user: User, headers: Headers) {
  const { step, impersonated } = await getSecondFactorStep(user, headers);
  if (step === "ok") return null;
  const split = chatSplit();
  if (split && !impersonated && onChatOrigin(headers) && !wayInJustRan(headers)) redirect(wayInUrl(split, headers.get(PATH_HEADER)));
  const status = await factorStatus(user.id);
  return <SecondFactorGate step={step} totp={status.totp} passkeys={status.passkeys} impersonated={impersonated} />;
}
