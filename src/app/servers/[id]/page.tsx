import { headers } from "next/headers";
import { getAuthenticatedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { auth } from "@clerk/nextjs/server";
import { getServerMember } from "@/lib/rbac";
import ChatContainer from "@/components/chat/ChatContainer";
import MembersList from "@/components/chat/MembersList";
import Link from "next/link";
import Icon from "@/components/Icon";
import DebugToggle from "@/components/DebugToggle";

interface ServerChatPageProps {
  params: Promise<{ id: string }>;
}

export default async function ServerChatPage({ params }: ServerChatPageProps) {
  const { id: serverId } = await params;
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    (await auth()).redirectToSignIn({ returnBackUrl: `/servers/${serverId}` });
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
          <h1 className="state-title">No access</h1>
          <p className="state-text">
            You are not a member of this server. Ask its owner for an invite link.
          </p>
          <Link href="/servers" className="btn">
            Your servers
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
          <h1 className="state-title">Server not found</h1>
          <p className="state-text">
            This server does not exist or was deleted.
          </p>
          <Link href="/servers" className="btn">
            Your servers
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
            <p className="eyebrow">Server</p>
            <h1 className="server-info-title">{server.name}</h1>
            {server.isRestricted && (
              <p className="server-info-meta">
                <span className="chip">
                  <Icon name="lock" size={12} /> Restricted: guests read only
                </span>
              </p>
            )}
          </div>
          <Link href="/servers" className="btn btn-secondary btn-sm">
            <Icon name="arrow-left" /> Back
          </Link>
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
