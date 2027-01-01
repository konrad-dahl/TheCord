// The chat client's screens, each drawn from the answer of its endpoint under /api/chat (lib/chat-page-data/types). They are the
// bodies of src/site/pages/ServersPage, ServerChatPage and MessagesPage with the server-only reads taken out: who the person is comes
// from the answer, and what a page did with `redirect()`, `notFound()` and
// `redirectToSignIn()` is a state of the answer (see ChatClient).
//
// This client is served only where the encryption is on, so its messages are always drawn, written and searched through the person's
// device, whatever the answer says. The answer's `encrypted` field picks nothing: where it is not `true` the server is saying something
// that cannot be so, and the workspace stops the composer and tells the person (`saysOpen`).
import type { ComponentProps } from "react";
import Link from "next/link";
import Avatar from "@/components/Avatar";
import Icon from "@/components/Icon";
import InviteControls from "@/components/InviteControls";
import LeaveServerButton from "@/components/LeaveServerButton";
import ServersList from "@/components/ServersList";
import SealedNamesDevice from "@/components/chat/SealedNamesDevice";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import GroupPeople, { GroupPeopleProvider } from "@/components/chat/GroupPeople";
import MembersList from "@/components/chat/MembersList";
import { Panel, PanelTrack } from "@/components/chat/Panels";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { ServerIcon, ServerNameText } from "@/components/chat/SealedNames";
import ServerMenu from "@/components/chat/ServerMenu";
import WaitingLink from "@/components/server/WaitingLink";
import ServerRail from "@/components/chat/ServerRail";
import EncryptedDirectWorkspace from "@/components/direct/EncryptedDirectWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import SealedSettingsName from "@/components/settings/SealedSettingsName";
import ServerNotificationButton from "@/components/notifications/ServerNotificationButton";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { MessagesPageOk, ReportsOk, ServerPageOk, ServerSettingsOk, ServersPage } from "@/lib/chat-page-data/types";
import ReportsView from "@/site/pages/ReportsView";
import ServerSettingsView from "@/site/pages/ServerSettingsView";
import { tintOf } from "@/lib/tint";
import { pathTo } from "@/site/routes";

/** Opens the person's device for the groups under it; the chat client gives the loader of its lazy chunk (e2ee-loader.ts). */
export type OpenDevice = (profile: string) => ReturnType<NonNullable<ComponentProps<typeof E2eeProvider>["open"]>>;

export function ServersScreen({ data, openDevice }: { data: ServersPage; openDevice: OpenDevice }) {
  return (
    <SealedNamesDevice needed={data.servers.some((s) => s.nameSealed)} profile={data.viewerId} openDevice={openDevice}>
      <div className="page">
        <ServersList initialServers={data.servers} firstName={data.firstName} />
      </div>
    </SealedNamesDevice>
  );
}

/** A server the person has no access to, or an address that names no server: the same two cards the server's page drew. */
export function ServerState({ kind }: { kind: "noAccess" | "notFound" }) {
  const { lang, t } = useI18n();
  const missing = kind === "notFound";
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name={missing ? "help" : "ban"} size={24} />
        </span>
        <h1 className="state-title">{missing ? t.server.notFoundTitle : t.server.noAccessTitle}</h1>
        <p className="state-text">{missing ? t.server.notFoundText : t.server.noAccessText}</p>
        <Link href={pathTo(lang, "servers")} className="btn">
          {t.common.yourServers}
        </Link>
      </div>
    </div>
  );
}

/**
 * The server gave another server's page than the one the address names. What is on it would be read as this one's and what is pressed done
 * to the other, so none of it is drawn.
 */
function AnotherServers() {
  const { lang, t } = useI18n();
  return (
    <div className="state-page" data-another-server>
      <div className="state-card" role="alert">
        <span className="state-icon">
          <Icon name="ban" size={24} />
        </span>
        <h1 className="state-title">{t.chatClient.anotherServerTitle}</h1>
        <p className="state-text">{t.chatClient.anotherServerText}</p>
        <Link href={pathTo(lang, "servers")} className="btn">
          {t.common.yourServers}
        </Link>
      </div>
    </div>
  );
}

/**
 * A server's settings: the body ServerSettingsPage draws, from the answer of /api/chat/servers/[id]/settings. This client runs the
 * encryption, so a new name is sealed and somebody is let in on the person's device. `serverId` is
 * the address's: what the page does, it does to the server the person went to.
 */
export function ServerSettingsScreen({ data, serverId, openDevice }: { data: ServerSettingsOk; serverId: string; openDevice: OpenDevice }) {
  const { lang } = useI18n();
  if (data.serverId !== serverId) return <AnotherServers />;
  return <ServerSettingsView lang={lang} data={data} openDevice={openDevice} />;
}

/** A server's queue of reports: the body ReportsPage draws, from the answer of /api/chat/servers/[id]/reports. */
export function ReportsScreen({ data, serverId, openDevice }: { data: ReportsOk; serverId: string; openDevice: OpenDevice }) {
  const { lang } = useI18n();
  if (data.serverId !== serverId) return <AnotherServers />;
  const view = <ReportsView lang={lang} data={data} />;
  // A server on end-to-end encryption: the device opens its name for the page's heading
  return data.serverId && data.nameSealed ? (
    <SealedSettingsName serverId={data.serverId} nameSealed={data.nameSealed} profile={data.viewerId} openDevice={openDevice}>
      {view}
    </SealedSettingsName>
  ) : (
    view
  );
}

export function ServerScreen({ data, serverId, openDevice }: { data: ServerPageOk; serverId: string; openDevice: OpenDevice }) {
  const { lang, t } = useI18n();
  const serversPath = pathTo(lang, "servers");
  const { server, member, channels, rail: railServers, moderates, openReports, waiting, invite, timeouts } = data;
  const serverNameSealed = server.nameSealed;
  const channelId = data.channelId;

  // The server's name and actions sit on top of the channel column.
  const header = (
    <div className="server-info-header">
      <ServerMenu>
        <div className="server-info-head">
          {serverNameSealed ? (
            <ServerIcon className="avatar avatar-md server-info-icon" plain="" sealed serverId={serverId} pictureId={server.iconId} />
          ) : (
            <Avatar className="avatar avatar-md server-info-icon" name={server.name} tintId={serverId} pictureId={server.iconId} />
          )}
          <h1 className="server-info-title">{serverNameSealed ? <ServerNameText plain="" sealed /> : server.name}</h1>
        </div>
        {/* The description is plain text, placed as a text node */}
        {server.description && <p className="server-info-description">{server.description}</p>}
        <p className="server-info-meta">
          <span className="role-label">{t.common.roles[member.role] ?? member.role}</span>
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
            <InviteControls serverId={serverId} inviteCode={invite.code} expiresAt={invite.expiresAt} maxUses={invite.maxUses} uses={invite.uses} preview={invite.preview} nameSealed={serverNameSealed} encrypted sealing={member.role === "OWNER"} />
          )}
          {/* The owner hands the server over in its settings before leaving it */}
          {member.role !== "OWNER" && <LeaveServerButton serverId={serverId} serverName={serverNameSealed ? "" : server.name} nameSealed={!!serverNameSealed} memberId={member.id} />}
          {moderates && (
            <Link href={pathTo(lang, "serverReports", { id: serverId })} className="btn btn-secondary btn-sm" title={t.safety.reportsLinkTitle}>
              <Icon name="flag" /> {openReports > 0 ? t.safety.reportsLinkCount(openReports) : t.safety.reportsLink}
            </Link>
          )}
          {moderates && (
            <Link
              href={pathTo(lang, "serverSettings", { id: serverId })}
              className="btn btn-secondary btn-sm"
              title={member.role === "OWNER" ? t.serverSettings.linkOwnerTitle : t.serverSettings.linkTitle}
            >
              <Icon name="sliders" /> {member.role === "OWNER" ? t.serverSettings.linkOwner : t.serverSettings.link}
            </Link>
          )}
        </div>
      </ServerMenu>
      <WaitingLink serverId={serverId} waiting={waiting} />
    </div>
  );

  const workspaceProps = {
    serverId,
    header,
    rail: <ServerRail servers={railServers} activeId={serverId} />,
    initialChannels: channels,
    channelId,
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
        <PanelTrack className={`server-chat-page has-panels ${tintOf(serverId)}`}>
          {/* Channel column (server name on top) and the chat; the workspace holds the live connection for both */}
          <E2eeProvider enabled profile={data.viewer.id} open={() => openDevice(data.viewer.id)}>
            <EncryptedServerWorkspace key={serverId} {...workspaceProps} serverNameSealed={serverNameSealed} saysOpen={data.encrypted !== true} />
          </E2eeProvider>

          {/* Sidebar: Members */}
          <Panel name="members">
            <div className="chat-sidebar">
              <MembersList members={data.members} currentUserId={data.viewer.id} currentUserRole={member.role} serverId={serverId} timeouts={timeouts} />
              <GroupPeople />
            </div>
          </Panel>
        </PanelTrack>
        </GroupPeopleProvider>
      </PresenceProvider>
    </BlocksProvider>
  );
}

/**
 * The person's direct messages: the list of conversations, and beside it the conversation the address names (none on the list's own
 * address). The conversations are made and read on the person's device.
 */
export function MessagesScreen({ data, openDevice }: { data: MessagesPageOk; openDevice: OpenDevice }) {
  const { active } = data;
  const workspaceProps = {
    viewer: data.viewer,
    initialConversations: data.conversations,
    initialNow: data.now,
    waitingToJoin: data.waitingToJoin,
    memberOf: data.rail.map((server) => server.id),
    active,
    rail: <ServerRail servers={data.rail} activeId={null} messagesActive />,
  };

  return (
    <BlocksProvider initial={data.blockedIds}>
      <E2eeProvider enabled profile={data.viewer.id} open={() => openDevice(data.viewer.id)}>
        <PanelTrack className="server-chat-page has-panels direct-page" initial={active ? "chat" : "drawer"}>
          <EncryptedDirectWorkspace {...workspaceProps} saysOpen={data.encrypted !== true} />
        </PanelTrack>
      </E2eeProvider>
    </BlocksProvider>
  );
}
