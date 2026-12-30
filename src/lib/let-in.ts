import type { Applicant } from "@/lib/e2ee/people";

/** The part of the person's device this uses (`E2eeClient.people`). */
export interface LettingIn {
  approve(serverId: string, userId: string, key: string): Promise<void>;
  withdraw(serverId: string, userId: string): Promise<void>;
  carryOut(serverId: string, userId: string): Promise<{ inside: boolean }>;
}

/** The server said no, in its own words (or none): the person is banned, or no longer asks. */
export class LetInRefused extends Error {}

/**
 * One press lets a person in (src/lib/e2ee/admission.ts): the device decides for the identity key that was on the screen, the server
 * makes them a member (`accept`, for somebody who asks to join), and the device tells the group and adds their devices. The decision
 * comes first, so a page that closes half way leaves it on the device, which carries it out at its next visit. It is taken back only
 * when the server refused; with no answer the server may have done it, and the decision stands.
 */
export async function letPersonIn({ people, serverId, applicant, accept }: { people: LettingIn; serverId: string; applicant: Applicant; accept?: () => Promise<Response> }): Promise<{ inside: boolean }> {
  if (!applicant.key) throw new Error("There is no identity to approve");
  await people.approve(serverId, applicant.userId, applicant.key);
  if (accept) {
    const answer = await accept();
    if (!answer.ok) {
      const { error } = (await answer.json().catch(() => ({}))) as { error?: unknown };
      if (answer.status < 500) await people.withdraw(serverId, applicant.userId);
      throw new LetInRefused(typeof error === "string" ? error : "");
    }
  }
  return people.carryOut(serverId, applicant.userId);
}
