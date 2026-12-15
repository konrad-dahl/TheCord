import { NextResponse } from "next/server";
import type { MemberRole, ModerationAction, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { timeoutActive } from "./moderation";

/**
 * The moderation facts that live in the database: the timeout a person is under in a server, the ban that keeps them
 * out of one, and the audit entry every action writes. The pure rules are in moderation.ts.
 */

/** The timeout the person is under in this server right now, or null. A row whose time has passed is no timeout. */
export async function getActiveTimeout(userId: string, serverId: string, now: Date = new Date()) {
  const timeout = await prisma.timeout.findUnique({ where: { serverId_userId: { serverId, userId } } });
  return timeout && timeoutActive(timeout.until, now) ? timeout : null;
}

/** What a client is told about a timeout: when it ends and why. The people who set it are not part of it. */
export function toTimeoutWire(timeout: { until: Date; reason: string }) {
  return { until: timeout.until.toISOString(), reason: timeout.reason };
}

/**
 * The answer of a route that posts when the person is timed out, or null when they are not. 403 with `error: "timed_out"`
 * (the interface turns it into a sentence in its language) and the two facts that make it a stated reason: when it ends
 * and why. Every route that posts calls this after the check of the role: a message with its replies and files, a
 * reaction, a file for the composer and the typing signal.
 */
export async function timeoutRefusal(userId: string, serverId: string, now: Date = new Date()): Promise<NextResponse | null> {
  const timeout = await getActiveTimeout(userId, serverId, now);
  if (!timeout) return null;
  return NextResponse.json({ error: "timed_out", ...toTimeoutWire(timeout) }, { status: 403 });
}

/** Thrown inside a moderation transaction when the member it was about is already gone, so nothing is written for it. */
export class MemberGoneError extends Error {
  constructor() {
    super("Member not found");
  }
}

/** The ban of this person from this server, or null. */
export async function getBan(userId: string, serverId: string) {
  return prisma.ban.findUnique({ where: { serverId_userId: { serverId, userId } } });
}

export interface AuditInput {
  serverId: string;
  action: ModerationAction;
  actorId: string;
  /** The person the action was about; null for a message whose author is gone. */
  targetId: string | null;
  reason?: string | null;
  durationSeconds?: number;
  /** For ROLE_CHANGE: the role the person was given. */
  role?: MemberRole;
}

/**
 * The write of one audit entry. It takes the client it is to run on, so the route puts it in the same transaction as the
 * action: an action leaves exactly one entry, and one that fails leaves none.
 */
export function writeAudit(db: Prisma.TransactionClient | typeof prisma, entry: AuditInput) {
  return db.auditEntry.create({
    data: {
      serverId: entry.serverId,
      action: entry.action,
      actorId: entry.actorId,
      targetId: entry.targetId,
      reason: entry.reason ?? null,
      durationSeconds: entry.durationSeconds ?? null,
      role: entry.role ?? null,
    },
  });
}
