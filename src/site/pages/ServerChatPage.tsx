import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite, getServerMember } from "@/lib/rbac";
import { getActiveTimeout, getBan, toTimeoutWire } from "@/lib/moderation-db";
import { roleCanModerate } from "@/lib/moderation";
import BannedNotice from "@/site/pages/BannedNotice";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { sealedOnWire } from "@/lib/sealed-names";
import { ServerIcon, ServerNameText } from "@/components/chat/SealedNames";
import ServerRail from "@/components/chat/ServerRail";
import ServerMenu from "@/components/chat/ServerMenu";
import { Panel, PanelTrack } from "@/components/chat/Panels";
import MembersList from "@/components/chat/MembersList";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { blockedIdsOf } from "@/lib/blocks";
import { openReportCount } from "@/lib/reports";
import Link from "next/link";
import InviteControls from "@/components/InviteControls";
import { liveInvitesInclude, pickLiveInvite } from "@/lib/invites";
import LeaveServerButton from "@/components/LeaveServerButton";
import Icon from "@/components/Icon";
import Avatar from "@/components/Avatar";
import DebugToggle from "@/components/DebugToggle";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import { PUBLIC_USER_SELECT, toPublicMember, toPublicUser } from "@/lib/public-user";
import { firstChannel, toRealtimeChannel } from "@/lib/realtime/channel";
import { listReadableChannels } from "@/lib/channel-access";
import ServerNotificationButton from "@/components/notifications/ServerNotificationButton";
import { toServerSettings } from "@/lib/notification-levels";
import { messageIdFromParam, messagePath } from "@/lib/message-link";
import { readVoiceConfig } from "@/lib/voice/config";
import { channelsForUnread, membershipForUnread, serverUnread, unreadByChannel } from "@/lib/unread";

interface ServerChatPageProps {
  lang: Lang;
  /** The address of a channel has both values; the server's own address has only the id and shows its first channel. */
  params: Promise<{ id: string; channelId?: string }>;
  /** A channel's address may carry `?m=<message id>`: the channel opens at that message. */
  searchParams?: Promise<{ m?: string | string[] }>;
}

export default async function ServerChatPage({ lang, params, searchParams }: ServerChatPageProps) {
  const { id: serverId, channelId } = await params;
  const linkedMessageId = channelId ? messageIdFromParam((await searchParams)?.m) : null;
  const { t } = getT(lang);
  const serversPath = pathTo(lang, "servers");
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(
      channelId
        ? linkedMessageId
          ? messagePath(lang, serverId, channelId, linkedMessageId)
          : pathTo(lang, "channel", { id: serverId, channelId })
        : pathTo(lang, "server", { id: serverId }),
    );
    return null;
  }
  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  // Check membership
  const member = await getServerMember(user.id, serverId);
  if (!member) {
    // A banned person, and a person who was removed and sees this page again, read why they are out
    const ban = await getBan(user.id, serverId);
    if (ban) {
      const banned = await prisma.server.findUnique({ where: { id: serverId }, select: { name: true, nameSealed: true } });
      // A server on end-to-end encryption holds its row's id as its name: a person who is out has no key for the real one
      if (banned) return <BannedNotice lang={lang} serverName={e2eeEnabled() && banned.nameSealed ? t.sealedChannels.serverNameLocked : banned.name} reason={ban.reason} />;
    }
    return (
      <div className="state-page">
        <div className="state-card">
          <span className="state-icon">
            <Icon name="ban" size={24} />
          </span>
          <h1 className="state-title">{t.server.noAccessTitle}</h1>
          <p className="state-text">
            {t.server.noAccessText}
          </p>
          <Link href={serversPath} className="btn">
            {t.common.yourServers}
          </Link>
        </div>
      </div>
    );
  }

  // Fetch server details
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

  if (!server) {
    return (
      <div className="state-page">
        <div className="state-card">
          <span className="state-icon">
            <Icon name="help" size={24} />
          </span>
          <h1 className="state-title">{t.server.notFoundTitle}</h1>
          <p className="state-text">
            {t.server.notFoundText}
          </p>
          <Link href={serversPath} className="btn">
            {t.common.yourServers}
          </Link>
        </div>
      </div>
    );
  }

  // The channels this person reads: a private channel they are not on is not in the list, and its address is a missing page
  const channels = (await listReadableChannels(user.id, serverId)).map(toRealtimeChannel);

  if (!channelId) {
    // The server's own address shows its first channel, at that channel's address.
    const first = firstChannel(channels);
    if (first) redirect(pathTo(lang, "channel", { id: serverId, channelId: first.id }));
  } else if (!channels.some((c) => c.id === channelId)) {
    // A channel id the server does not have, one that belongs to another server, or a private one this person does not read
    notFound();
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
  const serverNameSealed = encrypted && server.nameSealed ? sealedOnWire(server.nameSealed) : null;
  const unreadMap = encrypted ? new Map<string, { unread: boolean; mentions: number }>() : await unreadByChannel(memberships);
  const initialUnread = Object.fromEntries(channels.map((c) => [c.id, unreadMap.get(c.id) ?? { unread: false, mentions: 0 }]));
  // The person's own notification settings for this server, for the menus; a channel they cannot read has no entry
  const ownMembership = memberships.find((m) => m.serverId === serverId);
  const readable = new Set(channels.map((c) => c.id));
  const ownNotifications = toServerSettings((ownMembership?.notifications ?? []).filter((row) => row.channelId === null || readable.has(row.channelId)));
  const otherMentions = encrypted
    ? 0
    : memberships.filter((m) => m.serverId !== serverId).reduce((sum, m) => sum + serverUnread(m.server.channels, unreadMap).mentions, 0);

  // The person's servers for the phone's rail, each with what is unread in it
  const railServers = memberships.map((m) => {
    const sealed = encrypted && !!m.server.nameSealed;
    return { id: m.serverId, name: sealed ? "" : m.server.name, ...(sealed && { nameSealed: true }), iconId: m.server.iconId, ...serverUnread(m.server.channels, unreadMap) };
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

  // The server's name and actions sit on top of the channel column.
  const header = (
    <div className="server-info-header">
      <ServerMenu>
        <div className="server-info-head">
          {serverNameSealed ? (
            <ServerIcon className="avatar avatar-md bg-tertiary server-info-icon" plain="" sealed pictureId={server.iconId} />
          ) : (
            <Avatar className="avatar avatar-md bg-tertiary server-info-icon" name={server.name} pictureId={server.iconId} />
          )}
          <h1 className="server-info-title">{serverNameSealed ? <ServerNameText plain="" sealed /> : server.name}</h1>
        </div>
        {/* The description is plain text, placed as a text node */}
        {server.description && <p className="server-info-description">{server.description}</p>}
        <p className="server-info-meta">
          <span className={`role-label role-${member.role.toLowerCase()}`}>{t.common.roles[member.role] ?? member.role}</span>
          {server.isRestricted && (
            <span className="chip">
              <Icon name="lock" size={12} /> {t.server.restricted}
            </span>
          )}
        </p>
        <div className="server-info-actions">
          <Link href={serversPath} className="btn btn-secondary btn-sm">
            <Icon name="arrow-left" /> {t.server.back}
          </Link>
          <ServerNotificationButton />
          {showInvite && (() => {
            const live = pickLiveInvite(server.invites);
            return (
              <InviteControls
                serverId={serverId}
                inviteCode={live?.token ?? null}
                expiresAt={live?.expiresAt.toISOString() ?? null}
                maxUses={live?.maxUses ?? null}
                uses={live?.uses ?? 0}
              />
            );
          })()}
          {/* The owner hands the server over in its settings before leaving it */}
          {member.role !== "OWNER" && <LeaveServerButton serverId={serverId} serverName={serverNameSealed ? "" : server.name} nameSealed={!!serverNameSealed} memberId={member.id} />}
          {moderates && (
            <Link
              href={pathTo(lang, "serverReports", { id: serverId })}
              className="btn btn-secondary btn-sm"
              title={t.safety.reportsLinkTitle}
            >
              <Icon name="flag" /> {openReports > 0 ? t.safety.reportsLinkCount(openReports) : t.safety.reportsLink}
            </Link>
          )}
          {moderates && (
            <Link
              href={pathTo(lang, "serverSettings", { id: serverId })}
              className="btn btn-secondary btn-sm"
              title={member.role === "OWNER" ? t.serverSettings.linkOwnerTitle : t.serverSettings.linkTitle}
            >
              <Icon name="lock" /> {member.role === "OWNER" ? t.serverSettings.linkOwner : t.serverSettings.link}
            </Link>
          )}
        </div>
      </ServerMenu>
    </div>
  );

  // The same props for both workspaces: the encrypted one only changes where the messages, what is unread and the search come from
  const workspaceProps = {
    serverId,
    header,
    rail: <ServerRail servers={railServers} activeId={serverId} />,
    initialChannels: channels,
    channelId: channelId ?? null,
    currentMember: { id: member.id, role: member.role, user: toPublicUser(user) },
    isRestricted: server.isRestricted,
    initialMembers: server.members.map((m) => toPublicUser(m.user)),
    initialRoles: Object.fromEntries(server.members.map((m) => [m.userId, m.role])),
    initialUnread,
    initialNotifications: ownNotifications,
    otherMentions,
    initialTimeout: ownTimeout ? toTimeoutWire(ownTimeout) : null,
    initialMessageId: linkedMessageId,
    voiceAvailable: readVoiceConfig() !== null,
    legacyFrozen: !!server.e2eeEnabledAt,
  };

  return (
    <BlocksProvider initial={blockedIds}>
    <PresenceProvider>
      {/* Three columns on a wide screen; on a phone a row of panels to swipe between: drawer, chat, members */}
      <PanelTrack className="server-chat-page has-panels">
        {/* Channel column (server name on top) and the chat; the workspace holds the live connection for both */}
        {encrypted ? (
          <E2eeProvider enabled profile={user.id}>
            <EncryptedServerWorkspace key={serverId} {...workspaceProps} serverNameSealed={serverNameSealed} />
          </E2eeProvider>
        ) : (
          <ServerWorkspace {...workspaceProps} />
        )}

        {/* Sidebar: Members */}
        <Panel name="members">
          <div className="chat-sidebar">
            {/* Members List */}
            <MembersList
              members={server.members.map(toPublicMember)}
              currentUserId={user.id}
              currentUserRole={member.role}
              serverId={serverId}
              timeouts={timeouts}
            />

            <DebugToggle />
          </div>
        </Panel>
      </PanelTrack>
    </PresenceProvider>
    </BlocksProvider>
  );
}
