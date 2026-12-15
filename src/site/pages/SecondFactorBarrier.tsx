import type { User } from "@prisma/client";
import SecondFactorGate from "@/components/auth/SecondFactorGate";
import { getSecondFactorStep } from "@/lib/second-factor/step";
import { factorStatus } from "@/lib/second-factor/store";

/**
 * The second-factor step of every page that acts for a signed-in person. Returns what to show in place of the page
 * (the set-up for a person with no factor, the check for one whose session has not shown it), or null when the session
 * holds a proof and the page goes on. It sits in each page and not in the layout on purpose: a soft navigation fetches
 * the page alone and does not run the layout again, so a check in the layout would not stand in front of it.
 * src/__tests__/second-factor-gate.test.ts fails when a page that reads the signed-in person does not call it.
 */
export async function secondFactorBarrier(user: User, headers: Headers) {
  const { step, impersonated } = await getSecondFactorStep(user, headers);
  if (step === "ok") return null;
  const status = await factorStatus(user.id);
  return <SecondFactorGate step={step} totp={status.totp} passkeys={status.passkeys} impersonated={impersonated} />;
}
