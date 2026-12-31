import type { Prisma, SecurityEvent, SecurityEventKind } from "@prisma/client";
import { hashBrowserId } from "./browser-id";
import { prisma } from "./prisma";
import { queueSecurityAlert } from "./security-mail";
import { purgeEndedSuspensions } from "./suspension-after-deletion";

export { hashBrowserId };

/**
 * The log of what happened to a person's own account (the SecurityEvent table). Each event is written by the code that sees
 * it happen (the sign-in sync, the stream guard, the sensitive account routes), through `recordSecurityEvent`; the two about a
 * suspension are written by scripts/suspend-account.mjs, which is no part of the app, and are not mailed. The person
 * reads their own in Settings and in the data export, and no route reads another person's.
 *
 * TheCord's own second step (authenticator app, passkeys, backup codes) is changed by its own routes under
 * /api/user/second-factor, and each of them writes its event when the change has been made (lib/second-factor/events.ts). Clerk
 * does the signing in, in its own windows, and tells the app nothing (no webhook: that is a setting on the Clerk instance all
 * projects share), so what Clerk itself holds of a person's sign-in (its factors, its passkeys, its backup codes) is seen by
 * comparing what Clerk says now with what it saw at the last sign-in (User.securityState), see lib/session-sync.ts. The two
 * sources hold different things, so no change is written by both.
 */

/** How long an event is kept: 12 months. An older one is deleted (purgeSecurityEvents) and is never read in the meantime. */
export const SECURITY_EVENT_RETENTION_MONTHS = 12;

/** The kinds, in the order the log's explanation lists them. */
export const SECURITY_EVENT_KINDS = [
  "SIGN_IN_NEW_BROWSER",
  "SECOND_FACTOR_ADDED",
  "SECOND_FACTOR_REMOVED",
  "PASSKEY_ADDED",
  "PASSKEY_REMOVED",
  "BACKUP_CODES_REGENERATED",
  "BACKUP_CODE_USED",
  "SECOND_FACTOR_LOCKED",
  "SESSION_ENDED",
  "STEP_UP_USED",
  "ACCOUNT_SUSPENDED",
  "ACCOUNT_RESTORED",
] as const satisfies readonly SecurityEventKind[];

/** The oldest time an event may have and still be kept. */
export function retentionCutoff(now: Date = new Date()): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - SECURITY_EVENT_RETENTION_MONTHS);
  return cutoff;
}

const MAX_DETAIL = 120;

/** The detail of an event that was seen at Clerk (the comparison in lib/session-sync.ts) and not made in TheCord; the log shows it as a short phrase. */
export const AT_CLERK = "at-clerk";

export interface RecordOptions {
  detail?: string | null;
  browserHash?: string | null;
  device?: string | null;
  /** False writes the row and sends nothing (the first browser of an account that has just been made). */
  mail?: boolean;
  /** The change is part of the person's first set-up: its mail waits for the set-up window and says everything that was added (lib/security-mail.ts). */
  setup?: boolean;
  /** The change was seen at Clerk, not made in TheCord: the mail says so. */
  atClerk?: boolean;
}

/**
 * Writes the events of one change to an account: one row for each kind given, in the order given. `detail` is a short plain
 * line (never an address, token or code). A failure to write is logged and swallowed: the log must never be the reason a
 * sign-in or a request fails. A kind whose row could not be written is not mailed.
 *
 * Events of an alert kind (SECURITY_ALERT_KINDS in lib/security-mail.ts) are also mailed to the person, all of one call as one
 * mail, with the `device` of the request that saw them: the mail is queued after the rows are
 * written and is never waited for. Call it after the change has been made, so a change that failed writes nothing.
 */
export async function recordSecurityEvent(
  userId: string,
  kind: SecurityEventKind | readonly SecurityEventKind[],
  options: RecordOptions = {},
  db: Pick<Prisma.TransactionClient, "securityEvent"> = prisma,
): Promise<void> {
  const written: SecurityEventKind[] = [];
  for (const one of ([] as readonly SecurityEventKind[]).concat(kind)) {
    try {
      await db.securityEvent.create({
        data: {
          userId,
          kind: one,
          detail: options.detail ? options.detail.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL) : null,
          browserHash: options.browserHash ?? null,
        },
      });
      written.push(one);
    } catch (error) {
      console.error("security event not written:", one, error);
    }
  }
  if (written.length && options.mail !== false) {
    queueSecurityAlert(userId, written, { device: options.device ?? null }, { setup: options.setup, atClerk: options.atClerk });
  }
}

/** What a browser calls itself, as a short label for the log: "Firefox on Linux". Nothing else of the header is kept. */
export function browserLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : null;
  const system = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad|iPod/.test(ua)
        ? "iOS"
        : /Mac OS X|Macintosh/.test(ua)
          ? "macOS"
          : /Linux|X11/.test(ua)
            ? "Linux"
            : null;
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown browser";
}

/** An event as the person reads it, in Settings and in the export: the kind, the short line and when. No id, no hash. */
export interface SecurityEventView {
  kind: SecurityEventKind;
  detail: string | null;
  at: Date;
}

export const toSecurityEventView = (event: Pick<SecurityEvent, "kind" | "detail" | "createdAt">): SecurityEventView => ({
  kind: event.kind,
  detail: event.detail,
  at: event.createdAt,
});

/** Events the person may read are the person's own and not older than the retention, newest first. */
export async function listSecurityEvents(userId: string, limit?: number, now: Date = new Date()): Promise<SecurityEventView[]> {
  const rows = await prisma.securityEvent.findMany({
    where: { userId, createdAt: { gte: retentionCutoff(now) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { kind: true, detail: true, createdAt: true },
    ...(limit ? { take: limit } : {}),
  });
  return rows.map(toSecurityEventView);
}

/** Deletes every event older than the retention. Returns how many went. */
export async function purgeSecurityEvents(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.securityEvent.deleteMany({ where: { createdAt: { lt: retentionCutoff(now) } } });
  return count;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes the events past the retention now and once a day after that, and with them the suspensions of deleted accounts that have
 * ended. Retention is time and nothing else (no event tells the
 * app that a row has turned a year old), so a daily job is the right shape here. It is started once per process, by
 * src/instrumentation.ts, and does not keep the process alive.
 */
export function startSecurityEventPurge(): void {
  const globalState = globalThis as unknown as { thecordSecurityPurge?: ReturnType<typeof setInterval> };
  if (globalState.thecordSecurityPurge) return;
  const run = async () => {
    await purgeSecurityEvents().catch((error) => console.error("security event purge failed:", error));
    await purgeEndedSuspensions().catch((error) => console.error("purge of ended suspensions failed:", error));
  };
  void run();
  globalState.thecordSecurityPurge = setInterval(run, DAY_MS);
  globalState.thecordSecurityPurge.unref?.();
}
