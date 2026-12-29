import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { writeAudit } from "./moderation-db";
import { removeStoredFiles } from "./uploads";
import { hasHistory } from "./server-names";
import type { SwitchNames } from "./sealed-names";

/**
 * The cut-over of one server to end-to-end encryption (audit 2.2.14; D-0417, D-0423).
 *
 * - **The switch** is the owner's, per server and one way: `Server.e2eeEnabledAt` is set once and never cleared. In the same
 *   transaction the plain names go: the owner's device sends the server's name and every channel's name sealed under a key the
 *   server does not have, and each `name` column is overwritten with the row's id (src/lib/sealed-names.ts), as is the
 *   channel name in the moderation log's entries about who reads a channel. A dump of the database then holds no readable name.
 *   For a server with no history (`hasHistory` in src/lib/server-names.ts) the owner's device makes the switch by itself when the
 *   owner opens the server; one with history is switched by the owner's own hand.
 * - **The freeze** follows from it. The plaintext history of the server stays readable, labelled as not encrypted, and no route
 *   writes to it any more: no new message, no edit, no new reaction, no file for a plaintext message, no new pin. Taking
 *   something away stays possible (deleting a message, taking a reaction back, lifting a pin), since that only shrinks what
 *   the server can read.
 * - **The purge** is the owner's second act: it deletes every frozen message of the server with its files, edit trails,
 *   reactions and mentions, the copy of the reported text in the server's reports, and the search vector, which is a column
 *   of the message and so goes with the row. Then the tables are vacuumed so the dead rows and the index entries are
 *   reclaimed. Backups still hold the rows until the window below has passed.
 * - There is no way to copy the history across into the encrypted server on someone's behalf (D-0417: existing plaintext is
 *   deleted once end-to-end encryption is live): what was said before is read-only and then gone.
 *
 * Nothing here runs unless `E2EE_ENABLED=true` (the routes check it), and a server that was never switched is untouched.
 */

/**
 * How long backups still hold what was deleted: a nightly copy of the database is kept 7 days, and the daily image of the whole
 * server, which holds those copies too, is kept 7 days more (the privacy text names the 14 days). Only after this many days
 * from the purge is "the operator cannot read this server's history" true of the whole of it.
 */
export const LEGACY_BACKUP_WINDOW_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;

/** What the owner is told will disappear, counted from the database. */
export interface LegacyCounts {
  messages: number;
  /** Files of the server's channels, including a file uploaded and never sent. */
  files: number;
  /** Their size on disk, in bytes. */
  fileBytes: number;
  /** Earlier texts kept for a message that was reported and edited. */
  editTrails: number;
  reactions: number;
  /** Reports of this server that hold a copy of a reported message's text. */
  reportCopies: number;
}

export interface CutoverStatus {
  /** When the owner switched the server; null while it is not switched. */
  enabledAt: string | null;
  /** The legacy history is read-only: the same moment as `enabledAt`. */
  frozen: boolean;
  purgedAt: string | null;
  /** When the backups have rolled past the purge: from then on the whole history is out of reach. Null before the purge. */
  backupsRollAt: string | null;
  /** True once `backupsRollAt` has passed. */
  backupsRolled: boolean;
}

export function backupRollAt(purgedAt: Date): Date {
  return new Date(purgedAt.getTime() + LEGACY_BACKUP_WINDOW_DAYS * DAY_MS);
}

export function toCutoverStatus(server: { e2eeEnabledAt?: Date | null; legacyPurgedAt?: Date | null }, now: Date = new Date()): CutoverStatus {
  const roll = server.legacyPurgedAt ? backupRollAt(server.legacyPurgedAt) : null;
  return {
    enabledAt: server.e2eeEnabledAt?.toISOString() ?? null,
    frozen: !!server.e2eeEnabledAt,
    purgedAt: server.legacyPurgedAt?.toISOString() ?? null,
    backupsRollAt: roll?.toISOString() ?? null,
    backupsRolled: roll !== null && roll.getTime() <= now.getTime(),
  };
}

type Db = Prisma.TransactionClient | typeof prisma;

const inServer = (serverId: string): Prisma.MessageWhereInput => ({ serverId });
const filesOf = (serverId: string): Prisma.AttachmentWhereInput => ({ channel: { serverId }, e2ee: false });

/** What would be deleted by a purge of this server right now. */
export async function countLegacy(serverId: string, db: Db = prisma): Promise<LegacyCounts> {
  const [messages, files, size, editTrails, reactions, reportCopies] = await Promise.all([
    db.message.count({ where: inServer(serverId) }),
    db.attachment.count({ where: filesOf(serverId) }),
    db.attachment.aggregate({ where: filesOf(serverId), _sum: { size: true } }),
    db.messageEdit.count({ where: { message: inServer(serverId) } }),
    db.reaction.count({ where: { message: inServer(serverId) } }),
    db.report.count({ where: { serverId, targetText: { not: null } } }),
  ]);
  return { messages, files, fileBytes: size._sum.size ?? 0, editTrails, reactions, reportCopies };
}

/** True once the owner has switched the server: the plaintext routes of it refuse writes. */
export async function isFrozen(serverId: string): Promise<boolean> {
  const server = await prisma.server.findUnique({ where: { id: serverId }, select: { e2eeEnabledAt: true } });
  return !!server?.e2eeEnabledAt;
}

/**
 * The answer of a plaintext write route for a server that is switched to end-to-end encryption, or null when the server is
 * not. 409 `legacy_frozen`: the history is read-only, and what is said now is said encrypted. Every route that writes
 * plaintext into a server calls this after its checks of who may.
 */
export async function frozenRefusal(serverId: string): Promise<NextResponse | null> {
  if (!(await isFrozen(serverId))) return null;
  return NextResponse.json({ error: "legacy_frozen" }, { status: 409 });
}

export type SwitchResult = { ok: true; enabledAt: Date } | { ok: false; reason: "not_owner" | "already_switched" | "names_mismatch" | "has_history" };

/** Thrown inside the switch when the sealed names do not match the server's channels, so nothing is written. */
class NamesMismatchError extends Error {}
/** Thrown inside a switch that was only for a server with no history, so nothing is written. */
class HasHistoryError extends Error {}

/**
 * Switches the server, once, and writes one audit entry in the same transaction. The update names what it expects (the caller
 * is the owner, the switch is unset), so two requests, or an ownership change in between, switch it once at most. `names` must
 * hold a sealed name for every channel the server has and for none that it has not (a channel made or removed since the owner's
 * device read the list is `names_mismatch`, and nothing is written): then each plain name is replaced by the row's id. With
 * `emptyOnly` a server with history is `has_history`, counted in the same transaction, and nothing is written either.
 */
export async function switchServer(serverId: string, actorId: string, names: SwitchNames, { emptyOnly = false, now = new Date() }: { emptyOnly?: boolean; now?: Date } = {}): Promise<SwitchResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const done = await tx.server.updateMany({ where: { id: serverId, ownerId: actorId, e2eeEnabledAt: null }, data: { e2eeEnabledAt: now, name: serverId, nameSealed: names.server } });
      if (done.count === 0) {
        const server = await tx.server.findUnique({ where: { id: serverId }, select: { ownerId: true, e2eeEnabledAt: true } });
        return { ok: false as const, reason: server && server.ownerId === actorId && server.e2eeEnabledAt ? ("already_switched" as const) : ("not_owner" as const) };
      }
      if (emptyOnly && hasHistory(await countLegacy(serverId, tx))) throw new HasHistoryError();
      const channels = await tx.channel.findMany({ where: { serverId }, select: { id: true } });
      const named = Object.keys(names.channels);
      if (channels.length !== named.length || channels.some((c) => !(c.id in names.channels))) throw new NamesMismatchError();
      for (const { id } of channels) await tx.channel.update({ where: { id }, data: { name: id, nameSealed: names.channels[id] } });
      // The moderation log's entries about who reads a channel carry the channel's name as text
      await tx.auditEntry.updateMany({ where: { serverId, action: "CHANNEL_ACCESS" }, data: { reason: null } });
      await writeAudit(tx, { serverId, action: "E2EE_SWITCH", actorId, targetId: null });
      return { ok: true as const, enabledAt: now };
    });
  } catch (error) {
    if (error instanceof NamesMismatchError) return { ok: false, reason: "names_mismatch" };
    if (error instanceof HasHistoryError) return { ok: false, reason: "has_history" };
    throw error;
  }
}

/** The tables a purge leaves dead rows and index entries in, vacuumed afterwards. Fixed names: never built from input. */
export const PURGED_TABLES = ["Message", "MessageEdit", "Reaction", "Mention", "Attachment", "Report"] as const;

export type PurgeResult =
  | { ok: true; purgedAt: Date; deleted: LegacyCounts; vacuumed: string[] }
  | { ok: false; reason: "not_owner" | "not_switched" | "already_purged" };

/**
 * Deletes the frozen plaintext of one server: the messages (reactions, mentions, edit trails and the file rows go with them),
 * the files that never reached a message, the copy of the reported text in the server's reports, in one transaction that also
 * sets `legacyPurgedAt` and writes the audit entry (so a purge that fails leaves nothing half done and no entry). After the
 * commit the files are removed from the disk, then the tables are vacuumed. The counts it returns are what was deleted.
 *
 * Only for a switched server, and once: the update that sets `legacyPurgedAt` is conditional, so two requests purge once.
 * What is said in the server from now on is encrypted and is no row of these tables, so a second purge would have nothing to do.
 */
export async function purgeLegacy(serverId: string, actorId: string, now: Date = new Date()): Promise<PurgeResult> {
  const outcome = await prisma.$transaction(async (tx) => {
    const server = await tx.server.findUnique({ where: { id: serverId }, select: { ownerId: true, e2eeEnabledAt: true, legacyPurgedAt: true } });
    if (!server || server.ownerId !== actorId) return { ok: false as const, reason: "not_owner" as const };
    if (!server.e2eeEnabledAt) return { ok: false as const, reason: "not_switched" as const };
    if (server.legacyPurgedAt) return { ok: false as const, reason: "already_purged" as const };

    const claimed = await tx.server.updateMany({ where: { id: serverId, ownerId: actorId, e2eeEnabledAt: { not: null }, legacyPurgedAt: null }, data: { legacyPurgedAt: now } });
    if (claimed.count === 0) return { ok: false as const, reason: "already_purged" as const };

    const deleted = await countLegacy(serverId, tx);
    const fileRows = await tx.attachment.findMany({ where: filesOf(serverId), select: { id: true } });
    // The messages go first: their reactions, mentions, edit trails and attached file rows cascade. A file uploaded and never
    // sent has no message, so its row is deleted by the second statement.
    await tx.message.deleteMany({ where: inServer(serverId) });
    await tx.attachment.deleteMany({ where: filesOf(serverId) });
    await tx.report.updateMany({ where: { serverId, targetText: { not: null } }, data: { targetText: null } });
    await writeAudit(tx, { serverId, action: "LEGACY_PURGE", actorId, targetId: null });
    return { ok: true as const, deleted, ids: fileRows.map((row) => row.id) };
  });
  if (!outcome.ok) return outcome;

  // After the commit, never before: a purge that fails must leave the files in place. A file that cannot be removed is logged.
  await removeStoredFiles(outcome.ids);
  return { ok: true, purgedAt: now, deleted: outcome.deleted, vacuumed: await vacuumPurged() };
}

/**
 * VACUUM (FULL) of the tables the purge emptied. A plain VACUUM only marks the dead rows reusable: the deleted text stays in the
 * table's file until something overwrites it (measured on a scratch Postgres, 2026-12-19: a message deleted and vacuumed was still
 * found in the data file). FULL writes the live rows to a new file and removes the old one, and rebuilds the indexes, the search
 * index among them (the GIN index of `searchVector`). It holds a lock on the table while it runs. It cannot run inside a
 * transaction, so it is its own statement for each table. A failure (a role that may not vacuum, a lock) is logged and does not undo the purge: the rows are already gone,
 * and autovacuum reclaims the space the same way a little later. Returns the tables it did vacuum.
 */
export async function vacuumPurged(): Promise<string[]> {
  const done: string[] = [];
  for (const table of PURGED_TABLES) {
    try {
      await prisma.$executeRawUnsafe(`VACUUM (FULL) "${table}"`);
      done.push(table);
    } catch (error) {
      console.error(`VACUUM of ${table} after a legacy purge failed:`, error);
    }
  }
  return done;
}
