import type { MemberRole, ModerationAction } from "@prisma/client";
import { prisma } from "./prisma";
import { PUBLIC_USER_SELECT, toPublicUser, type PublicUser } from "./public-user";

/**
 * Reading the audit log of a server: the entries newest first, a page at a time, each with its two people in the
 * public shape ({ id, name }). The log keeps links to accounts and no names, so an account that was deleted since reads
 * as null here and the page says "Deleted user". An email address never leaves this file.
 */

export const AUDIT_PAGE_SIZE = 50;

export interface AuditRow {
  id: string;
  action: ModerationAction;
  actor: PublicUser | null;
  target: PublicUser | null;
  reason: string | null;
  durationSeconds: number | null;
  /** For ROLE_CHANGE: the role the person was given. */
  role: MemberRole | null;
  /** An ISO time. */
  createdAt: string;
}

export interface AuditPage {
  entries: AuditRow[];
  /** The entry to pass as `before` for the next, older page; null on the last page. */
  nextBefore: string | null;
}

/** The newest page of the server's log, or the one after the entry `before` (an id that is not one of this server's starts at the newest). */
export async function loadAuditPage(serverId: string, before?: string | null): Promise<AuditPage> {
  const cursor = before
    ? await prisma.auditEntry.findFirst({ where: { id: before, serverId }, select: { createdAt: true, id: true } })
    : null;

  const rows = await prisma.auditEntry.findMany({
    where: {
      serverId,
      ...(cursor && {
        OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
      }),
    },
    include: { actor: { select: PUBLIC_USER_SELECT }, target: { select: PUBLIC_USER_SELECT } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: AUDIT_PAGE_SIZE + 1,
  });

  const page = rows.slice(0, AUDIT_PAGE_SIZE);
  return {
    entries: page.map((row) => ({
      id: row.id,
      action: row.action,
      actor: row.actor ? toPublicUser(row.actor) : null,
      target: row.target ? toPublicUser(row.target) : null,
      reason: row.reason,
      durationSeconds: row.durationSeconds,
      role: row.role,
      createdAt: row.createdAt.toISOString(),
    })),
    nextBefore: rows.length > AUDIT_PAGE_SIZE ? page[page.length - 1].id : null,
  };
}
