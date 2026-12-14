import { MemberRole } from "@prisma/client";

/**
 * The rules of moderation that need no database, so the server routes and the member list in the browser read the
 * same ones: who outranks whom, how long a timeout may be, how long a reason may be and when a timeout is over.
 */

/** The longest reason an owner or a moderator can give, in characters. */
export const REASON_MAX = 300;

/** A timeout lasts from one minute to one week. A week is also what keeps its end inside the range a browser timer accepts. */
export const TIMEOUT_MIN_SECONDS = 60;
export const TIMEOUT_MAX_SECONDS = 7 * 24 * 60 * 60;

/** The lengths the member list offers: a minute, five minutes, ten minutes, an hour, a day and a week. */
export const TIMEOUT_PRESET_SECONDS = [60, 300, 600, 3600, 86400, 604800] as const;

const RANK: Record<MemberRole, number> = {
  [MemberRole.GUEST]: 0,
  [MemberRole.MODERATOR]: 1,
  [MemberRole.OWNER]: 2,
};

/**
 * The ladder every moderation action follows: the owner is over the moderators, who are over the guests. A role acts
 * only on a role strictly below it, so nobody acts on an equal or a higher one: a moderator cannot act on another
 * moderator or on the owner, a guest on no one, and the owner on no one else of their own rank (there is only one).
 */
export function outranks(actor: MemberRole, target: MemberRole): boolean {
  return RANK[actor] > RANK[target];
}

/** Whether a timeout that ends at `until` still holds at `now`. At the very moment it ends it is over. */
export function timeoutActive(until: Date, now: Date = new Date()): boolean {
  return until.getTime() > now.getTime();
}

/** The reason as it is stored: trimmed, or null when nothing is left. */
export function cleanReason(reason: string | null | undefined): string | null {
  const text = (reason ?? "").trim();
  return text === "" ? null : text;
}

/** Whether a role may moderate at all (and so read the audit log and the ban list): the owner and the moderators. A guest outranks no one. */
export function roleCanModerate(role: MemberRole): boolean {
  return outranks(role, MemberRole.GUEST);
}
