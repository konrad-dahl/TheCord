import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import ChatContainer from "@/components/chat/ChatContainer";
import MembersList from "@/components/chat/MembersList";
import Link from "next/link";
import CopyInviteButton from "@/components/CopyInviteButton";
import Icon from "@/components/Icon";
import DebugToggle from "@/components/DebugToggle";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

interface ServerChatPageProps {
  lang: Lang;
  params: Promise<{ id: string }>;
}

export default async function ServerChatPage({ lang, params }: ServerChatPageProps) {
  const { id: serverId } = await params;
  const { t } = getT(lang);
  const serversPath = pathTo(lang, "servers");
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "server", { id: serverId }));
    return null;
  }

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
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
        orderBy: [
          { role: "asc" }, // OWNER first
          { createdAt: "asc" },
        ],
      },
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

  return (
    <div className="server-chat-page">
      {/* Main Chat Area */}
      <div className="chat-main-area">
        <ChatContainer
          serverId={serverId}
          currentMember={{
            id: member.id,
            role: member.role,
            user: {
              id: user.id,
              name: user.name,
              email: user.email,
            },
          }}
          isRestricted={server.isRestricted}
        />
      </div>

      {/* Sidebar: Server Info + Members */}
      <div className="chat-sidebar">
        {/* Server Info Header */}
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
            <CopyInviteButton inviteCode={server.inviteCode} />
          </div>
        </div>

        {/* Members List */}
        <MembersList
          members={server.members}
          currentUserId={user.id}
          currentUserRole={member.role}
          serverId={serverId}
        />

        <DebugToggle />
      </div>
    </div>
  );
}
