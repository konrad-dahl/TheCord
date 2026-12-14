import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite, getServerMember } from "@/lib/rbac";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import MembersList from "@/components/chat/MembersList";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import Link from "next/link";
import CopyInviteButton from "@/components/CopyInviteButton";
import Icon from "@/components/Icon";
import DebugToggle from "@/components/DebugToggle";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { PUBLIC_USER_SELECT, toPublicMember, toPublicUser } from "@/lib/public-user";
import { channelOrder, toRealtimeChannel } from "@/lib/realtime/channel";
import { membershipForUnread, serverUnread, unreadByChannel } from "@/lib/unread";

interface ServerChatPageProps {
  lang: Lang;
  /** The address of a channel has both values; the server's own address has only the id and shows its first channel. */
  params: Promise<{ id: string; channelId?: string }>;
}

export default async function ServerChatPage({ lang, params }: ServerChatPageProps) {
  const { id: serverId, channelId } = await params;
  const { t } = getT(lang);
  const serversPath = pathTo(lang, "servers");
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(
      channelId ? pathTo(lang, "channel", { id: serverId, channelId }) : pathTo(lang, "server", { id: serverId }),
    );
    return null;
  }
  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  // Check membership
  const member = await getServerMember(user.id, serverId);
  if (!member) {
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
      channels: { orderBy: channelOrder },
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

  const channels = server.channels.map(toRealtimeChannel);

  if (!channelId) {
    // The server's own address shows its first channel, at that channel's address.
    if (channels[0]) redirect(pathTo(lang, "channel", { id: serverId, channelId: channels[0].id }));
  } else if (!channels.some((c) => c.id === channelId)) {
    // A channel id the server does not have, or one that belongs to another server
    notFound();
  }

  // What is unread in every channel of every server of this person: this server's channels get their own marks, and
  // the mentions waiting elsewhere count in the tab's title with this server's
  const memberships = await prisma.member.findMany({ where: { userId: user.id }, select: membershipForUnread });
  const unreadMap = await unreadByChannel(memberships);
  const initialUnread = Object.fromEntries(channels.map((c) => [c.id, unreadMap.get(c.id) ?? { unread: false, mentions: 0 }]));
  const otherMentions = memberships
    .filter((m) => m.serverId !== serverId)
    .reduce((sum, m) => sum + serverUnread(m.server.channels, unreadMap).mentions, 0);

  // Only an owner or a moderator sees the invite link
  const showInvite = await canGenerateInvite(user.id, serverId);

  // The server's name and actions sit on top of the channel column.
  const header = (
    <div className="server-info-header">
      <div className="server-info-text">
        <p className="eyebrow">{t.server.eyebrow}</p>
        <h1 className="server-info-title">{server.name}</h1>
        <p className="server-info-meta">
          <span className={`role-label role-${member.role.toLowerCase()}`}>{t.common.roles[member.role] ?? member.role}</span>
          {server.isRestricted && (
            <span className="chip">
              <Icon name="lock" size={12} /> {t.server.restricted}
            </span>
          )}
        </p>
      </div>
      <div className="server-info-actions">
        <Link href={serversPath} className="btn btn-secondary btn-sm">
          <Icon name="arrow-left" /> {t.server.back}
        </Link>
        {showInvite && <CopyInviteButton inviteCode={server.inviteCode} />}
      </div>
    </div>
  );

  return (
    <PresenceProvider>
      <div className="server-chat-page">
        {/* Channel column (server name on top) and the chat; the workspace holds the live connection for both */}
        <ServerWorkspace
          serverId={serverId}
          header={header}
          initialChannels={channels}
          channelId={channelId ?? null}
          currentMember={{
            id: member.id,
            role: member.role,
            user: toPublicUser(user),
          }}
          isRestricted={server.isRestricted}
          initialMembers={server.members.map((m) => toPublicUser(m.user))}
          initialUnread={initialUnread}
          otherMentions={otherMentions}
        />

        {/* Sidebar: Members */}
        <div className="chat-sidebar">
          {/* Members List */}
          <MembersList
            members={server.members.map(toPublicMember)}
            currentUserId={user.id}
            currentUserRole={member.role}
            serverId={serverId}
          />

          <DebugToggle />
        </div>
      </div>
    </PresenceProvider>
  );
}
