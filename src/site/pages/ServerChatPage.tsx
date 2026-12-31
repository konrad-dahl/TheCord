import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import BannedNotice from "@/site/pages/BannedNotice";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { ServerIcon, ServerNameText } from "@/components/chat/SealedNames";
import ServerRail from "@/components/chat/ServerRail";
import ServerMenu from "@/components/chat/ServerMenu";
import WaitingLink from "@/components/server/WaitingLink";
import { Panel, PanelTrack } from "@/components/chat/Panels";
import GroupPeople, { GroupPeopleProvider } from "@/components/chat/GroupPeople";
import MembersList from "@/components/chat/MembersList";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import Link from "next/link";
import InviteControls from "@/components/InviteControls";
import LeaveServerButton from "@/components/LeaveServerButton";
import Icon from "@/components/Icon";
import Avatar from "@/components/Avatar";
import DebugToggle from "@/components/DebugToggle";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import ServerNotificationButton from "@/components/notifications/ServerNotificationButton";
import { messageIdFromParam, messagePath } from "@/lib/message-link";
import { loadServerPage } from "@/lib/chat-page-data/server";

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

  const data = await loadServerPage(user, { lang, serverId, channelId, linkedMessageId });
  if (data.kind === "redirect") redirect(data.target);
  if (data.kind === "banned") {
    // A server on end-to-end encryption holds its row's id as its name: a person who is out has no key for the real one
    return <BannedNotice lang={lang} serverName={data.nameSealed ? t.sealedChannels.serverNameLocked : data.serverName} reason={data.reason} />;
  }
  if (data.kind === "noAccess") {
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
  if (data.kind === "notFound" && data.what === "server") {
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
  if (data.kind !== "ok") notFound();

  const { server, member, channels, rail: railServers, moderates, openReports, waiting, invite, timeouts } = data;
  const serverNameSealed = data.server.nameSealed;
  // With the encryption switch off there are no messages: the workspace is drawn with nothing to feed the chat, and says so
  const encrypted = e2eeEnabled();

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
          {invite && (
            <InviteControls serverId={serverId} inviteCode={invite.code} expiresAt={invite.expiresAt} maxUses={invite.maxUses} uses={invite.uses} preview={invite.preview} nameSealed={serverNameSealed} encrypted={data.encrypted} />
          )}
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
      <WaitingLink serverId={serverId} waiting={waiting} />
    </div>
  );

  // The same props for both workspaces: the encrypted one adds the messages, what is unread and the search, from the device
  const workspaceProps = {
    serverId,
    header,
    rail: <ServerRail servers={railServers} activeId={serverId} />,
    initialChannels: channels,
    channelId: channelId ?? null,
    currentMember: { id: member.id, role: member.role, user: data.viewer },
    isRestricted: server.isRestricted,
    initialMembers: data.members.map((m) => m.user),
    initialRoles: Object.fromEntries(data.members.map((m) => [m.userId, m.role])),
    initialUnread: data.unread,
    initialWaiting: Object.fromEntries(railServers.flatMap((s) => (s.waiting === undefined ? [] : [[s.id, s.waiting]]))),
    initialNotifications: data.notifications,
    initialTimeout: data.ownTimeout,
    initialMessageId: data.linkedMessageId,
    voiceAvailable: data.voiceAvailable,
  };

  return (
    <BlocksProvider initial={data.blockedIds}>
    <PresenceProvider>
      {/* Three columns on a wide screen; on a phone a row of panels to swipe between: drawer, chat, members */}
      <GroupPeopleProvider>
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
              members={data.members}
              currentUserId={user.id}
              currentUserRole={member.role}
              serverId={serverId}
              timeouts={timeouts}
            />

            {encrypted && <GroupPeople />}
            <DebugToggle />
          </div>
        </Panel>
      </PanelTrack>
      </GroupPeopleProvider>
    </PresenceProvider>
    </BlocksProvider>
  );
}
