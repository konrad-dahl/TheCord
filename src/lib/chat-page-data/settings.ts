import type { User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { outranks, roleCanModerate } from "@/lib/moderation";
import { loadAuditPage } from "@/lib/audit";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { sealedOnWire } from "@/lib/sealed-names";
import { LEGACY_BACKUP_WINDOW_DAYS, NO_HISTORY, toCutoverStatus } from "@/lib/legacy-cutover";
import { bannedOutcome } from "./out";
import type { ServerSettingsPage } from "./types";

export interface ServerSettingsParams {
  serverId: string;
  /** The id of the last entry of the page before (`?before=`); absent for the newest page. */
  before?: string | null;
}

/**
 * Everything a server's settings page is made of, for a person who is signed in, has shown the second factor and has accepted the
 * terms. Only the server's owner and its moderators read it: a guest and a person who is not a member get "noAccess" (or "banned",
 * with the reason, for a person the server banned) and no entry, request or ban is read for them.
 */
export async function loadServerSettingsPage(user: User, params: ServerSettingsParams): Promise<ServerSettingsPage> {
  const { serverId } = params;
  const before = params.before || null;

  const member = await getServerMember(user.id, serverId);
  if (!member) return (await bannedOutcome(user.id, serverId)) ?? { kind: "noAccess" };
  if (!roleCanModerate(member.role)) return { kind: "noAccess" };

  // The members the owner may hand the server to; a moderator is not offered the form
  const others =
    member.role === "OWNER"
      ? await prisma.member.findMany({
          where: { serverId, userId: { not: user.id } },
          include: { user: { select: PUBLIC_USER_SELECT } },
          orderBy: { createdAt: "asc" },
        })
      : [];

  // The people waiting to be let in (a refused request is not in the list), oldest first
  const waiting = await prisma.joinRequest.findMany({
    where: { serverId, status: "PENDING" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { createdAt: true, user: { select: PUBLIC_USER_SELECT } },
  });

  const [audit, bans] = await Promise.all([
    loadAuditPage(serverId, before),
    prisma.ban.findMany({
      where: { serverId },
      include: { user: { select: PUBLIC_USER_SELECT } },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  // Where the server stands in its switch to end-to-end encryption, shown only while the encryption is on
  const cutover =
    member.role === "OWNER" && e2eeEnabled()
      ? { status: toCutoverStatus(member.server), legacy: NO_HISTORY, backupWindowDays: LEGACY_BACKUP_WINDOW_DAYS }
      : null;

  // The encrypted groups the owner can restart, the server's own first
  const open =
    member.role === "OWNER" && e2eeEnabled()
      ? await prisma.e2eeGroup.findMany({ where: { serverId, closedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, channel: { select: { id: true, name: true, nameSealed: true } } } })
      : null;
  const restartable =
    open &&
    [...open.filter((g) => !g.channel), ...open.filter((g) => g.channel)].map((g) => ({
      groupId: g.id,
      channel: g.channel ? { id: g.channel.id, name: g.channel.nameSealed ? "" : g.channel.name, nameSealed: sealedOnWire(g.channel.nameSealed) } : null,
    }));

  return {
    kind: "ok",
    serverId,
    viewerId: user.id,
    server: {
      // A switched server's row holds its own id as the name: the page never gets it, only the sealed name the device opens
      name: member.server.nameSealed ? "" : member.server.name,
      nameSealed: sealedOnWire(member.server.nameSealed),
      iconId: member.server.iconId,
      description: member.server.description,
      requireApproval: member.server.requireApproval,
    },
    role: member.role,
    transferCandidates: others.map((m) => toPublicUser(m.user)),
    pending: waiting.map((row) => {
      const person = toPublicUser(row.user);
      return { userId: row.user.id, name: person.name, avatarId: person.avatarId, requestedAt: row.createdAt.toISOString() };
    }),
    audit,
    before,
    bans: bans.map((ban) => ({
      id: ban.id,
      userId: ban.userId,
      user: toPublicUser(ban.user),
      reason: ban.reason,
      createdAt: ban.createdAt.toISOString(),
      canUnban: outranks(member.role, ban.role),
    })),
    cutover,
    restartable,
  };
}
