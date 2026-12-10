import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { MemberRole } from "@prisma/client";
import Link from "next/link";
import Icon from "@/components/Icon";
import { getT } from "@/i18n/server";

interface InvitePageProps {
  params: Promise<{ code: string }>;
}

export default async function InvitePage({ params }: InvitePageProps) {
  const { code } = await params;
  const { t } = await getT();
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(`/invite/${code}`);
    return null;
  }

  const server = await prisma.server.findUnique({
    where: { inviteCode: code },
    include: {
      members: {
        where: { userId: user.id },
      },
      _count: {
        select: { members: true },
      },
    },
  });

  // Invalid invite code
  if (!server) {
    return (
      <div className="state-page">
        <div className="state-card">
          <span className="state-icon">
            <Icon name="ban" size={24} />
          </span>
          <h1 className="state-title">{t.invite.badTitle}</h1>
          <p className="state-text">
            {t.invite.badText}
          </p>
          <Link href="/servers" className="btn">
            {t.common.yourServers}
          </Link>
        </div>
      </div>
    );
  }

  // Already a member - redirect to server chat
  if (server.members.length > 0) {
    redirect(`/servers/${server.id}`);
  }

  // Join server as GUEST
  await prisma.member.create({
    data: {
      userId: user.id,
      serverId: server.id,
      role: MemberRole.GUEST,
    },
  });

  // Success - redirect to server chat
  redirect(`/servers/${server.id}`);
}
