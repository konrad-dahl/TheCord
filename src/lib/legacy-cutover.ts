import { prisma } from "./prisma";
import { writeAudit } from "./moderation-db";
import type { SwitchNames } from "./sealed-names";

/**
 * The switch of one server to end-to-end encryption (audit 2.2.14; D-0417, D-0423).
 *
 * The switch is the owner's, per server and one way: `Server.e2eeEnabledAt` is set once and never cleared. In the same transaction
 * the plain names go: the owner's device sends the server's name and every channel's name sealed under a key the server does not
 * have, and each `name` column is overwritten with the row's id (src/lib/sealed-names.ts), as is the channel name in the moderation
 * log's entries about who reads a channel. A dump of the database then holds no readable name. The owner's device makes the switch
 * by itself when the owner opens the server (`sealNewServer` in src/lib/server-names.ts).
 *
 * The messages of the time before the encryption, and the owner's deletion of them, are gone from the code. What is left of that is
 * `Server.legacyPurgedAt`, which says until when a backup can still hold what an owner had deleted.
 *
 * Nothing here runs unless `E2EE_ENABLED=true` (the routes check it), and a server that was never switched is untouched.
 */

/**
 * How long backups still hold what was deleted: a nightly copy of the database is kept 7 days, and the daily image of the whole
 * server, which holds those copies too, is kept 7 days more (the privacy text names the 14 days). Only after this many days
 * from the deletion is "the operator cannot read this server's history" true of the whole of it.
 */
export const LEGACY_BACKUP_WINDOW_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;

/**
 * What a server holds from before the encryption: nothing, since there is no table for it. A browser that still runs an older build
 * reads these counts before its owner's device seals a server's names, and seals none without them.
 */
export const NO_HISTORY = { messages: 0, files: 0, fileBytes: 0, editTrails: 0, reactions: 0, reportCopies: 0 } as const;

export interface CutoverStatus {
  /** When the server was switched; null while it is not. */
  enabledAt: string | null;
  /** The server is switched: the same moment as `enabledAt`. */
  frozen: boolean;
  /** When the owner had the readable messages from before the encryption deleted; null for a server where nobody did. */
  purgedAt: string | null;
  /** When the backups have rolled past that deletion: from then on the whole history is out of reach. Null without one. */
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

/** True once the server is switched: its names travel sealed, and a readable one is refused. */
export async function isSwitched(serverId: string): Promise<boolean> {
  const server = await prisma.server.findUnique({ where: { id: serverId }, select: { e2eeEnabledAt: true } });
  return !!server?.e2eeEnabledAt;
}

export type SwitchResult = { ok: true; enabledAt: Date } | { ok: false; reason: "not_owner" | "already_switched" | "names_mismatch" };

/** Thrown inside the switch when the sealed names do not match the server's channels, so nothing is written. */
class NamesMismatchError extends Error {}
/**
 * Switches the server, once, and writes one audit entry in the same transaction. The update names what it expects (the caller
 * is the owner, the switch is unset), so two requests, or an ownership change in between, switch it once at most. `names` must
 * hold a sealed name for every channel the server has and for none that it has not (a channel made or removed since the owner's
 * device read the list is `names_mismatch`, and nothing is written): then each plain name is replaced by the row's id.
 */
export async function switchServer(serverId: string, actorId: string, names: SwitchNames, now: Date = new Date()): Promise<SwitchResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const done = await tx.server.updateMany({ where: { id: serverId, ownerId: actorId, e2eeEnabledAt: null }, data: { e2eeEnabledAt: now, name: serverId, nameSealed: names.server } });
      if (done.count === 0) {
        const server = await tx.server.findUnique({ where: { id: serverId }, select: { ownerId: true, e2eeEnabledAt: true } });
        return { ok: false as const, reason: server && server.ownerId === actorId && server.e2eeEnabledAt ? ("already_switched" as const) : ("not_owner" as const) };
      }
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
    throw error;
  }
}
