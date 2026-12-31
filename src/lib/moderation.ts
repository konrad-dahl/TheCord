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

/**
 * Reports. A person reports a message or another person with one reason from this list and an optional line. The list is
 * short on purpose: it sorts the queue, and the line says the rest.
 */
export const REPORT_REASONS = ["SPAM", "HARASSMENT", "HATE", "THREATS", "ILLEGAL", "OTHER"] as const;
export type ReportReasonKey = (typeof REPORT_REASONS)[number];

/** The longest line a reporter can add, in characters. */
export const REPORT_NOTE_MAX = 300;

/** A person files at most this many reports in a day; more is refused with 429, so the queue cannot be flooded. */
export const REPORTS_PER_DAY = 20;

/** What the rule needs to know about a report to say who reads it. */
export interface ReportScope {
  /** The server whose owner and moderators read it; null for a report that only the site's owner reads. */
  serverId: string | null;
  /** The account that owns that server; null or left out for a report with no server. */
  ownerId?: string | null;
  /** The reported person; null once their account is gone. */
  targetUserId: string | null;
}

/** What it needs to know about the reader: who they are, their role in the report's server (null for none) and whether they run the site. */
export interface ReportReader {
  userId: string;
  role: MemberRole | null;
  isSiteOwner: boolean;
}

/** Whether the reported person owns the server the report is of. */
export function isAboutOwner(report: ReportScope): boolean {
  return report.serverId !== null && report.targetUserId !== null && report.targetUserId === report.ownerId;
}

/**
 * Who reads a report, and who may mark it handled (the same people). The reported person never does, in any role: an
 * owner or a moderator who is reported does not see it. A report of a server is read by that server's owner and
 * moderators; one about the server's owner, which may leave nobody there to read it, by the site's owner as well. A report with
 * no server (a direct message, or a person met outside a server) is read only by the site's owner. The rank ladder is not asked: reading a queue and closing a report act on no one.
 */
export function mayReadReport(report: ReportScope, reader: ReportReader): boolean {
  if (report.targetUserId !== null && report.targetUserId === reader.userId) return false;
  if (report.serverId !== null) return (reader.role !== null && roleCanModerate(reader.role)) || (reader.isSiteOwner && isAboutOwner(report));
  return reader.isSiteOwner;
}
