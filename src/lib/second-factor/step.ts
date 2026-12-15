import type { User } from "@prisma/client";
import { secondFactorGate, type Step } from "./gate";

/**
 * For a page or a server action: where the person stands with the second factor, and whether the session is an
 * impersonated one. A page cannot write a cookie, so it never renews the proof.
 */
export async function getSecondFactorStep(user: User, headers: Headers): Promise<{ step: Step; impersonated: boolean }> {
  const { step, session } = await secondFactorGate(user, headers, { renew: false });
  return { step, impersonated: Boolean(session?.impersonated) };
}
