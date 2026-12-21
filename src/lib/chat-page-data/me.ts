import type { User } from "@prisma/client";
import { secondFactorGate } from "@/lib/second-factor/gate";
import { secondFactorExempt } from "@/lib/second-factor/config";
import { factorStatus } from "@/lib/second-factor/store";
import { chatSplit } from "@/lib/chat-origin";
import { wayInJustRan } from "@/lib/chat-session";
import { SITE } from "@/site/routes";
import { unreadTotal } from "@/lib/direct";
import { currentTermsVersion, hasAcceptedTerms } from "@/lib/terms";
import { toPublicUser } from "@/lib/public-user";
import type { ChatMe, FactorNeeded, TermsNeeded } from "./types";

export interface LoadOptions {
  /** A route handler renews the proof it uses; a server component cannot write a cookie and passes false. Default true. */
  renew?: boolean;
}

/**
 * What the frame of every chat screen needs of the signed-in person: who they are, where they stand with the second factor and
 * the terms, the direct messages they have not read and which factors they have. The unread total is null for a session with no
 * proof or a person who has not accepted the terms: no live connection is opened for them, and it would be refused.
 */
export async function loadMe(user: User, headers: Headers, options: LoadOptions = {}): Promise<ChatMe> {
  const { step, session } = await secondFactorGate(user, headers, { renew: options.renew });
  const impersonated = Boolean(session?.impersonated);
  const accepted = hasAcceptedTerms(user);
  const [factors, total] = await Promise.all([
    secondFactorExempt() ? null : factorStatus(user.id),
    step === "ok" && accepted
      ? unreadTotal(user.id).catch((error) => {
          console.error("Unread direct messages:", error);
          return 0;
        })
      : null,
  ]);
  return {
    user: { ...toPublicUser(user), email: user.email },
    secondFactor: { step, impersonated, wayInJustRan: wayInJustRan(headers) },
    mainOrigin: (chatSplit() ?? { main: SITE }).main,
    terms: { accepted, acceptedVersion: user.termsVersion, currentVersion: currentTermsVersion() },
    unreadTotal: total,
    factors,
  };
}

/**
 * What stands in front of a screen's data, as the fields the client draws: the second factor first, then the terms, as the
 * pages have always ordered them. Null when the person may see the screen.
 */
export async function loadGate(user: User, headers: Headers, options: LoadOptions = {}): Promise<FactorNeeded | TermsNeeded | null> {
  const { step, session } = await secondFactorGate(user, headers, { renew: options.renew });
  if (step !== "ok") {
    const status = await factorStatus(user.id);
    return { kind: "factorNeeded", step, impersonated: Boolean(session?.impersonated), wayInJustRan: wayInJustRan(headers), totp: status.totp, passkeys: status.passkeys };
  }
  if (!hasAcceptedTerms(user)) return { kind: "termsNeeded", acceptedVersion: user.termsVersion, currentVersion: currentTermsVersion() };
  return null;
}
