import { prisma } from "@/lib/prisma";
import { getBan } from "@/lib/moderation-db";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { sealedOnWire, shownName } from "@/lib/sealed-names";
import type { RailEntry } from "./types";

export type Banned = { kind: "banned"; serverName: string; nameSealed: boolean; reason: string };

/**
 * What a person who is not a member of a server reads when the server banned them: the reason, and the server's name (never a sealed
 * one: a person who is out has no key for it). Null when there is no ban to tell of, and the caller answers "noAccess".
 */
export async function bannedOutcome(userId: string, serverId: string): Promise<Banned | null> {
  const ban = await getBan(userId, serverId);
  if (!ban) return null;
  const banned = await prisma.server.findUnique({ where: { id: serverId }, select: { name: true, nameSealed: true } });
  if (!banned) return null;
  const sealed = e2eeEnabled() && !!banned.nameSealed;
  return { kind: "banned", serverName: sealed ? "" : banned.name, nameSealed: sealed, reason: ban.reason };
}

/** One of the person's servers as the phone's rail shows it. A sealed name goes as `nameSealed`, with an empty `name`. */
export function toRailEntry(m: { serverId: string; server: { name: string; nameSealed: Uint8Array | null; iconId: string | null } }, waiting: Readonly<Record<string, number>>): RailEntry {
  return { id: m.serverId, name: shownName(m.server), ...(m.server.nameSealed && { nameSealed: sealedOnWire(m.server.nameSealed)! }), iconId: m.server.iconId, ...(m.serverId in waiting && { waiting: waiting[m.serverId] }) };
}
