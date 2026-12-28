import type { MemberRole, Prisma, ReportReason } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PUBLIC_USER_SELECT, toPublicUser, type PublicUser } from "@/lib/public-user";
import { canReadChannel } from "@/lib/channel-access";
import { cleanMessageText } from "@/lib/validations/plain-text";
import { mayReadReport, REPORT_TEXT_MAX, REPORTS_PER_DAY, type ReportReader } from "@/lib/moderation";
import { isSiteOwner } from "@/lib/site-owner";
import type { CreateReportInput } from "@/lib/validations/report";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { evidenceExpiry, evidenceText, verifyEvidence } from "@/lib/e2ee-server/report-evidence";

/**
 * Reports: filing one, reading the queue and closing a report. The rule for who reads a report is mayReadReport in
 * moderation.ts and every function here asks it, so the reported person never reads one and a report of a direct message
 * reaches the site's owner and nobody else.
 */

/** A report that could not be filed, with the status and the sentence the route answers. */
export interface ReportRefusal {
  ok: false;
  status: 400 | 404 | 429;
  error: string;
}

/** A report that was filed. `created` is false when the same person had already reported the same thing and it was still open. */
export interface ReportFiled {
  ok: true;
  created: boolean;
  id: string;
}

/** What a missing or unreadable target answers: one sentence for both, so an id reveals nothing. */
const NOT_FOUND: ReportRefusal = { ok: false, status: 404, error: "Nothing to report was found" };

/** The text kept with a reported message: cleaned like a message and cut to REPORT_TEXT_MAX characters (not splitting an emoji). */
export function keptText(content: string): string | null {
  const text = cleanMessageText(content);
  if (text === "") return null;
  const characters = [...text];
  return characters.length > REPORT_TEXT_MAX ? characters.slice(0, REPORT_TEXT_MAX).join("") : text;
}

/** Whether the two people share a conversation (a direct one), which lets one report the other outside a server. */
async function haveConversation(a: string, b: string): Promise<boolean> {
  const [one, two] = a < b ? [a, b] : [b, a];
  return (await prisma.conversation.findFirst({ where: { userOneId: one, userTwoId: two }, select: { id: true } })) !== null;
}

/** What a report is about, found and checked for this reporter. Null target ids are the person's own account or a gone one. */
interface Resolved {
  serverId: string | null;
  targetUserId: string | null;
  targetMessageId: string | null;
  targetDirectMessageId: string | null;
  targetText: string | null;
  /** A report of an end-to-end encrypted message: the verified evidence and what is kept of it. Never with a targetText. */
  e2ee?: { groupId: string; messageId: string; evidence: Buffer; commitment: Buffer };
}

/**
 * A message of an encrypted direct conversation. The server holds no text of it: the evidence the reporter's device sends is
 * checked against the sender's key log (verifyEvidence), and what is kept is that evidence, for 90 days, and a commitment. The
 * report goes to the site's owner (no server), and no targetText is written.
 */
async function resolveEncrypted(reporterId: string, input: Extract<CreateReportInput, { kind: "e2eeMessage" }>): Promise<Resolved | ReportRefusal> {
  if (!e2eeEnabled()) return NOT_FOUND;
  const conversation = await prisma.conversation.findUnique({ where: { id: input.conversationId }, select: { userOneId: true, userTwoId: true } });
  if (!conversation || (conversation.userOneId !== reporterId && conversation.userTwoId !== reporterId)) return NOT_FOUND;
  const binding = await prisma.e2eeDirect.findUnique({ where: { conversationId: input.conversationId }, select: { groupId: true } });
  if (!binding) return NOT_FOUND;
  const otherId = conversation.userOneId === reporterId ? conversation.userTwoId : conversation.userOneId;
  // The other person's account is gone: there is no key log of theirs left to check the message against
  if (otherId === null) return NOT_FOUND;
  if (input.evidence.senderId === reporterId) return { ok: false, status: 400, error: "You cannot report your own message" };

  const log = await prisma.e2eeKeyLogEntry.findMany({ where: { userId: otherId }, orderBy: { seq: "asc" }, take: 100, select: { seq: true, prevHash: true, entry: true, hash: true } });
  const checked = await verifyEvidence(input.evidence, { groupId: binding.groupId, senderId: otherId }, log);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  return {
    serverId: null,
    targetUserId: otherId,
    targetMessageId: null,
    targetDirectMessageId: null,
    targetText: null,
    e2ee: { groupId: binding.groupId, messageId: checked.messageId, evidence: checked.stored, commitment: checked.commitment },
  };
}

async function resolveTarget(reporterId: string, input: CreateReportInput): Promise<Resolved | ReportRefusal> {
  if (input.kind === "message") {
    const message = await prisma.message.findUnique({
      where: { id: input.messageId },
      select: { id: true, content: true, serverId: true, channelId: true, authorUserId: true, member: { select: { userId: true } } },
    });
    // A message the reporter cannot read (another server, a private channel they are not on) is a message that is not there
    if (!message || !(await canReadChannel(reporterId, message.channelId))) return NOT_FOUND;
    // The author kept on the message: a kick or a ban removes the membership, and the report still has to name them
    const authorId = message.authorUserId ?? message.member?.userId ?? null;
    if (authorId === reporterId) return { ok: false, status: 400, error: "You cannot report your own message" };
    return { serverId: message.serverId, targetUserId: authorId, targetMessageId: message.id, targetDirectMessageId: null, targetText: keptText(message.content) };
  }

  if (input.kind === "directMessage") {
    const message = await prisma.directMessage.findFirst({
      where: { id: input.messageId, conversation: { OR: [{ userOneId: reporterId }, { userTwoId: reporterId }] } },
      select: { id: true, content: true, authorId: true },
    });
    if (!message) return NOT_FOUND;
    if (message.authorId === reporterId) return { ok: false, status: 400, error: "You cannot report your own message" };
    // A direct message is read by two people, so it never goes to a server's moderators
    return { serverId: null, targetUserId: message.authorId, targetMessageId: null, targetDirectMessageId: message.id, targetText: keptText(message.content) };
  }

  if (input.kind === "e2eeMessage") return resolveEncrypted(reporterId, input);

  if (input.userId === reporterId) return { ok: false, status: 400, error: "You cannot report yourself" };
  const serverId = input.serverId ?? null;
  if (serverId) {
    const members = await prisma.member.findMany({ where: { serverId, userId: { in: [reporterId, input.userId] } }, select: { userId: true } });
    if (new Set(members.map((m) => m.userId)).size < 2) return NOT_FOUND;
  } else if (!(await haveConversation(reporterId, input.userId))) {
    return NOT_FOUND;
  }
  return { serverId, targetUserId: input.userId, targetMessageId: null, targetDirectMessageId: null, targetText: null };
}

/**
 * File a report. The target has to be something the reporter can see (a message they can read, a person they share a
 * server or a conversation with, and never themselves). The same report filed twice while the first is open answers the
 * first, and a person files at most REPORTS_PER_DAY a day.
 */
export async function fileReport(reporterId: string, input: CreateReportInput, now: Date = new Date()): Promise<ReportFiled | ReportRefusal> {
  const target = await resolveTarget(reporterId, input);
  if ("ok" in target) return target;

  const { e2ee, ...row } = target;
  const same: Prisma.ReportWhereInput = {
    reporterId,
    handledAt: null,
    targetMessageId: row.targetMessageId,
    targetDirectMessageId: row.targetDirectMessageId,
    targetUserId: row.targetUserId,
    serverId: row.serverId,
    ...(e2ee ? { e2eeGroupId: e2ee.groupId, e2eeMessageId: e2ee.messageId } : {}),
  };
  const existing = await prisma.report.findFirst({ where: same, select: { id: true } });
  if (existing) return { ok: true, created: false, id: existing.id };

  const today = await prisma.report.count({ where: { reporterId, createdAt: { gt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } } });
  if (today >= REPORTS_PER_DAY) return { ok: false, status: 429, error: "You have sent too many reports today" };

  const report = await prisma.report.create({
    data: {
      ...row,
      ...(e2ee ? { e2eeGroupId: e2ee.groupId, e2eeMessageId: e2ee.messageId, evidence: e2ee.evidence, evidenceExpiresAt: evidenceExpiry(now), commitment: e2ee.commitment } : {}),
      reporterId,
      reason: input.reason as ReportReason,
      note: input.note,
    },
    select: { id: true },
  });
  return { ok: true, created: true, id: report.id };
}

/** One report as the queue page shows it. No email address, and the reporter and the reported person in the public shape. */
export interface ReportRow {
  id: string;
  reason: ReportReason;
  note: string | null;
  createdAt: string;
  handledAt: string | null;
  handledBy: string | null;
  /** The reporter's name; null once their account is gone. */
  reporter: string | null;
  /** The reported person; null once their account is gone. */
  target: PublicUser | null;
  /** The text of the reported message as it stood; null for a report of a person. */
  text: string | null;
  /** What was reported: a message (channel or direct) or a person. */
  kind: "message" | "user";
  /** Whether the reported message is still there. */
  messageGone: boolean;
  /** A report of an encrypted message whose evidence has been deleted (90 days): the report is kept, the text is not. */
  evidenceExpired?: true;
}

const REPORT_SELECT = {
  id: true,
  reason: true,
  note: true,
  createdAt: true,
  handledAt: true,
  serverId: true,
  targetUserId: true,
  targetMessageId: true,
  targetDirectMessageId: true,
  targetText: true,
  e2eeMessageId: true,
  evidence: true,
  evidenceExpiresAt: true,
  commitment: true,
  reporter: { select: { name: true } },
  handledBy: { select: { name: true } },
  targetUser: { select: PUBLIC_USER_SELECT },
} satisfies Prisma.ReportSelect;

type ReportRecord = Prisma.ReportGetPayload<{ select: typeof REPORT_SELECT }>;

function toReportRow(report: ReportRecord, isMessage: boolean): ReportRow {
  // A report of an encrypted message reads its text from the evidence, which goes after 90 days; the commitment stays
  const encrypted = report.commitment !== null && report.commitment !== undefined;
  if (encrypted) {
    const live = report.evidence && report.evidenceExpiresAt && report.evidenceExpiresAt.getTime() > Date.now();
    const text = live ? evidenceText(report.evidence ?? null) : null;
    return {
      id: report.id,
      reason: report.reason,
      note: report.note,
      createdAt: report.createdAt.toISOString(),
      handledAt: report.handledAt ? report.handledAt.toISOString() : null,
      handledBy: report.handledBy?.name ?? null,
      reporter: report.reporter ? (report.reporter.name ?? "") : null,
      target: report.targetUser ? toPublicUser(report.targetUser) : null,
      text,
      kind: "message",
      messageGone: false,
      ...(text === null ? { evidenceExpired: true as const } : {}),
    };
  }
  return {
    id: report.id,
    reason: report.reason,
    note: report.note,
    createdAt: report.createdAt.toISOString(),
    handledAt: report.handledAt ? report.handledAt.toISOString() : null,
    handledBy: report.handledBy?.name ?? null,
    reporter: report.reporter ? (report.reporter.name ?? "") : null,
    target: report.targetUser ? toPublicUser(report.targetUser) : null,
    text: report.targetText,
    kind: isMessage ? "message" : "user",
    messageGone: isMessage && report.targetMessageId === null && report.targetDirectMessageId === null,
  };
}

/** The most reports a page of the queue holds. */
export const QUEUE_PAGE = 100;

/**
 * The queue a person reads: a server's reports (`serverId`) or the site's own (`null`). Open ones oldest first, so the
 * longest waiting is on top; handled ones newest first. The reports about the reader are left out, whatever their role,
 * and the caller has already checked the reader's right to this queue (asking mayReadReport again for each row would say
 * the same, and the database does the leaving out).
 */
export async function loadQueue(scope: { serverId: string | null }, viewerId: string, handled: boolean): Promise<ReportRow[]> {
  const rows = await prisma.report.findMany({
    where: {
      serverId: scope.serverId,
      handledAt: handled ? { not: null } : null,
      OR: [{ targetUserId: null }, { targetUserId: { not: viewerId } }],
    },
    select: REPORT_SELECT,
    orderBy: handled ? [{ handledAt: "desc" }, { id: "desc" }] : [{ createdAt: "asc" }, { id: "asc" }],
    take: QUEUE_PAGE,
  });
  return rows.map((row) => toReportRow(row, row.targetText !== null || row.targetMessageId !== null || row.targetDirectMessageId !== null || row.e2eeMessageId !== null));
}

/** How many open reports wait in a queue, the reports about the reader left out; the header link shows it. */
export async function openReportCount(scope: { serverId: string | null }, viewerId: string): Promise<number> {
  return prisma.report.count({
    where: { serverId: scope.serverId, handledAt: null, OR: [{ targetUserId: null }, { targetUserId: { not: viewerId } }] },
  });
}

/** The reader's standing for a report's server: their role there (null for none) and whether they run the site. */
async function readerFor(userId: string, serverId: string | null, siteOwner: boolean): Promise<ReportReader> {
  let role: MemberRole | null = null;
  if (serverId) {
    const member = await prisma.member.findFirst({ where: { userId, serverId }, select: { role: true } });
    role = member?.role ?? null;
  }
  return { userId, role, isSiteOwner: siteOwner };
}

/**
 * The queue as an API reader gets it: a server's (`serverId`) or the site's own (null). Null when this person may not read
 * that queue (the route answers 404, the same as for a server that does not exist), so no report is loaded for anyone the
 * rule refuses. The queue of a server is its owner's and moderators'; the site's own is the site's owner's; and a report
 * about the reader is never in the answer, in any role.
 */
export async function readQueue(viewer: { id: string; clerkId: string; orphanedAt?: Date | null }, scope: { serverId: string | null }, handled: boolean): Promise<ReportRow[] | null> {
  const reader = await readerFor(viewer.id, scope.serverId, isSiteOwner(viewer));
  if (!mayReadReport({ serverId: scope.serverId, targetUserId: null }, reader)) return null;
  return loadQueue(scope, viewer.id, handled);
}

/**
 * Mark a report handled. Null when there is no such report or the person may not read it (the route answers 404 for both).
 * Handling twice keeps the first time and the first person, also when two readers press at once: the write only lands on a
 * report that is still open.
 */
export async function markHandled(reportId: string, userId: string, siteOwner: boolean, now: Date = new Date()) {
  const report = await prisma.report.findUnique({ where: { id: reportId }, select: { id: true, serverId: true, targetUserId: true, handledAt: true } });
  if (!report) return null;
  const reader = await readerFor(userId, report.serverId, siteOwner);
  if (!mayReadReport(report, reader)) return null;
  if (report.handledAt) return { id: report.id, handledAt: report.handledAt.toISOString() };
  await prisma.report.updateMany({ where: { id: report.id, handledAt: null }, data: { handledAt: now, handledById: userId } });
  const stored = await prisma.report.findUnique({ where: { id: report.id }, select: { id: true, handledAt: true } });
  return stored ? { id: stored.id, handledAt: (stored.handledAt ?? now).toISOString() } : null;
}

/**
 * Deletes the evidence of every report whose 90 days are over (D-0417) and leaves the report, its reason and its commitment.
 * Returns how many went. Retention is time and nothing else: no event tells the app that a row has turned 90 days old.
 */
export async function purgeReportEvidence(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.report.updateMany({ where: { evidence: { not: null }, evidenceExpiresAt: { lt: now } }, data: { evidence: null } });
  return count;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Purges the expired evidence now and once a day after that: a daily job is the right shape for a retention period (it is
 * time-based, and there is no event to react to). Started once per process by src/instrumentation.ts; does not keep the
 * process alive. A reader never sees evidence past its date even before the job has run: the queue checks `evidenceExpiresAt`.
 */
export function startReportEvidencePurge(): void {
  const globalState = globalThis as unknown as { thecordReportPurge?: ReturnType<typeof setInterval> };
  if (globalState.thecordReportPurge) return;
  const run = () => purgeReportEvidence().catch((error) => console.error("report evidence purge failed:", error));
  void run();
  globalState.thecordReportPurge = setInterval(run, DAY_MS);
  globalState.thecordReportPurge.unref?.();
}
