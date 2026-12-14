import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { MemberRole } from "@prisma/client";
import Link from "next/link";
import Icon from "@/components/Icon";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import BannedNotice from "@/site/pages/BannedNotice";
import { getBan } from "@/lib/moderation-db";

interface InvitePageProps {
  lang: Lang;
  params: Promise<{ code: string }>;
}

export default async function InvitePage({ lang, params }: InvitePageProps) {
  const { code } = await params;
  const { t } = getT(lang);
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "invite", { code }));
    return null;
  }

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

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
          <Link href={pathTo(lang, "servers")} className="btn">
            {t.common.yourServers}
          </Link>
        </div>
      </div>
    );
  }

  // Already a member - redirect to server chat
  if (server.members.length > 0) {
    redirect(pathTo(lang, "server", { id: server.id }));
  }

  // A banned account is not admitted: it reads that it is banned, and why. A kick leaves no mark, so a kicked person joins again.
  const ban = await getBan(user.id, server.id);
  if (ban) return <BannedNotice lang={lang} serverName={server.name} reason={ban.reason} />;

  // Join server as GUEST
  await prisma.member.create({
    data: {
      userId: user.id,
      serverId: server.id,
      role: MemberRole.GUEST,
    },
  });

  // Success - redirect to server chat
  redirect(pathTo(lang, "server", { id: server.id }));
}
