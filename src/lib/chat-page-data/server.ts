import type { User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite, getServerMember } from "@/lib/rbac";
import { getActiveTimeout, getBan, toTimeoutWire } from "@/lib/moderation-db";
import { roleCanModerate } from "@/lib/moderation";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { sealedOnWire, shownName } from "@/lib/sealed-names";
import { blockedIdsOf } from "@/lib/blocks";
import { openReportCount } from "@/lib/reports";
import { liveInvitesInclude, pickLiveInvite } from "@/lib/invites";
import { PUBLIC_USER_SELECT, toPublicMember, toPublicUser } from "@/lib/public-user";
import { firstChannel, toRealtimeChannel } from "@/lib/realtime/channel";
import { listReadableChannels } from "@/lib/channel-access";
import { toServerSettings } from "@/lib/notification-levels";
import { readVoiceConfig } from "@/lib/voice/config";
import { voiceE2eeEnabled } from "@/lib/voice/e2ee-flag";
import { channelsForUnread, membershipForUnread, serverUnread, unreadByChannel } from "@/lib/unread";
import { pathTo } from "@/site/routes";
import type { Lang } from "@/i18n/dictionary";
import type { RailEntry, ServerPage } from "./types";

export interface ServerPageParams {
  lang: Lang;
  serverId: string;
  /** The channel in the address; absent on the server's own address, which redirects to its first channel. */
  channelId?: string;
  /** The message `?m=` names (already reduced to the shape of an id by messageIdFromParam); only a channel's address has one. */
  linkedMessageId?: string | null;
}

/**
 * Everything a server's page is made of, for a person who is signed in, has shown the second factor and has accepted the
 * terms (the page and the route check that before they ask). The outcomes a page used to act on (a redirect to the first
 * channel, a missing page, the notice to a banned person) are the `kind` of the answer.
 */
export async function loadServerPage(user: User, params: ServerPageParams): Promise<ServerPage> {
  const { lang, serverId, channelId } = params;
  const linkedMessageId = channelId ? (params.linkedMessageId ?? null) : null;

  const member = await getServerMember(user.id, serverId);
  if (!member) {
    // A banned person, and a person who was removed and sees this page again, read why they are out
    const ban = await getBan(user.id, serverId);
    if (ban) {
      const banned = await prisma.server.findUnique({ where: { id: serverId }, select: { name: true, nameSealed: true } });
      // A server on end-to-end encryption holds its row's id as its name: a person who is out has no key for the real one
      if (banned) {
        const sealed = e2eeEnabled() && !!banned.nameSealed;
        return { kind: "banned", serverName: sealed ? "" : banned.name, nameSealed: sealed, reason: ban.reason };
      }
    }
    return { kind: "noAccess" };
  }

  const server = await prisma.server.findUnique({
    where: { id: serverId },
    include: {
      members: {
        include: { user: { select: PUBLIC_USER_SELECT } },
        orderBy: [
          { role: "asc" }, // OWNER first
          { createdAt: "asc" },
        ],
      },
      invites: liveInvitesInclude(),
    },
  });
  if (!server) return { kind: "notFound", what: "server" };

  // The channels this person reads: a private channel they are not on is not in the list, and its address is a missing page
  const channels = (await listReadableChannels(user.id, serverId)).map(toRealtimeChannel);

  if (!channelId) {
    // The server's own address shows its first channel, at that channel's address.
    const first = firstChannel(channels);
    if (first) return { kind: "redirect", target: pathTo(lang, "channel", { id: serverId, channelId: first.id }) };
  } else if (!channels.some((c) => c.id === channelId)) {
    // A channel id the server does not have, one that belongs to another server, or a private one this person does not read
    return { kind: "notFound", what: "channel" };
  }

  // What is unread in every channel of every server of this person: this server's channels get their own marks, and
  // the mentions waiting elsewhere count in the tab's title with this server's
  const memberships = await prisma.member.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "asc" }, // the rail keeps the order the person joined in, so its tiles stay where they are
    select: { ...membershipForUnread(user.id), server: { select: { name: true, nameSealed: true, iconId: true, channels: channelsForUnread(user.id) } } },
  });
  // With the encryption switch on, what is unread is counted on the person's device from the messages it has opened (the server holds
  // ciphertext it cannot count), so the page starts with nothing unread and the workspace fills it in once the device is ready
  const encrypted = e2eeEnabled();
  // A server the owner switched keeps its name sealed on the members' devices and its row's id as the plain `name`: what the page draws
  // for it is the name the device opened (or a placeholder), never the row's value, so the plain text is not handed to the header at all
  const nameSealed = server.nameSealed ? sealedOnWire(server.nameSealed) : null;
  const unreadMap = encrypted ? new Map<string, { unread: boolean; mentions: number }>() : await unreadByChannel(memberships);
  const unread = Object.fromEntries(channels.map((c) => [c.id, unreadMap.get(c.id) ?? { unread: false, mentions: 0 }]));
  // The person's own notification settings for this server, for the menus; a channel they cannot read has no entry
  const ownMembership = memberships.find((m) => m.serverId === serverId);
  const readable = new Set(channels.map((c) => c.id));
  const notifications = toServerSettings((ownMembership?.notifications ?? []).filter((row) => row.channelId === null || readable.has(row.channelId)));
  const otherMentions = encrypted
    ? 0
    : memberships.filter((m) => m.serverId !== serverId).reduce((sum, m) => sum + serverUnread(m.server.channels, unreadMap).mentions, 0);

  // The person's servers for the phone's rail, each with what is unread in it
  const rail: RailEntry[] = memberships.map((m) => {
    return { id: m.serverId, name: shownName(m.server), ...(m.server.nameSealed && { nameSealed: sealedOnWire(m.server.nameSealed)! }), iconId: m.server.iconId, ...serverUnread(m.server.channels, unreadMap) };
  });

  // Only an owner or a moderator sees the invite link, the moderation log and who is timed out
  const showInvite = await canGenerateInvite(user.id, serverId);
  const moderates = roleCanModerate(member.role);
  const [blockedIds, openReports] = await Promise.all([blockedIdsOf(user.id), moderates ? openReportCount({ serverId }, user.id) : 0]);

  // A time-out the person is under: the composer says so, with the reason, until it ends
  const ownTimeout = await getActiveTimeout(user.id, serverId);
  const timeouts = moderates
    ? Object.fromEntries(
        (await prisma.timeout.findMany({ where: { serverId, until: { gt: new Date() } }, select: { userId: true, until: true } })).map(
          (row) => [row.userId, row.until.toISOString()],
        ),
      )
    : {};

  const live = showInvite ? pickLiveInvite(server.invites) : null;

  return {
    kind: "ok",
    encrypted,
    serverId,
    channelId: channelId ?? null,
    server: {
      id: server.id,
      name: nameSealed ? "" : server.name,
      nameSealed,
      description: server.description,
      iconId: server.iconId,
      isRestricted: server.isRestricted,
      legacyFrozen: !!server.e2eeEnabledAt,
    },
    viewer: toPublicUser(user),
    member: { id: member.id, role: member.role },
    channels,
    members: server.members.map((m) => ({ ...toPublicMember(m), createdAt: m.createdAt.toISOString() })),
    unread,
    notifications,
    otherMentions,
    rail,
    invite: showInvite
      ? { code: live?.token ?? null, expiresAt: live?.expiresAt.toISOString() ?? null, maxUses: live?.maxUses ?? null, uses: live?.uses ?? 0 }
      : null,
    moderates,
    openReports,
    timeouts,
    ownTimeout: ownTimeout ? toTimeoutWire(ownTimeout) : null,
    blockedIds,
    linkedMessageId,
    voiceAvailable: readVoiceConfig() !== null,
    ...(voiceE2eeEnabled() && { voiceE2ee: true as const }),
  };
}
