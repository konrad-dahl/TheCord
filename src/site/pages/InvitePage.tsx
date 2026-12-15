import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import Link from "next/link";
import Icon from "@/components/Icon";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import BannedNotice from "@/site/pages/BannedNotice";
import { getBan } from "@/lib/moderation-db";
import JoinInviteButton from "@/components/JoinInviteButton";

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

  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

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

  // A banned account is not admitted: it reads that it is banned, and why. A kick leaves no mark, so a kicked person can join again.
  const ban = await getBan(user.id, server.id);
  if (ban) return <BannedNotice lang={lang} serverName={server.name} reason={ban.reason} />;

  // Loading this page joins nobody: a link preview, a prefetch or a scanner that carries a session loads it too. The
  // person is added by the form below, a POST to /api/servers/join, which makes the same checks again.
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="users" size={24} />
        </span>
        <p className="state-text">{t.invite.cardLead}</p>
        <h1 className="state-title">{server.name}</h1>
        <p className="state-text">{t.servers.members(server._count.members)}</p>
        <p className="state-text">{t.invite.cardText}</p>
        <form action="/api/servers/join" method="post">
          <input type="hidden" name="lang" value={lang} />
          <input type="hidden" name="code" value={code} />
          <JoinInviteButton label={t.invite.join} />
        </form>
      </div>
    </div>
  );
}
