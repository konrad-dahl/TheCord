import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { roleCanShareInvite } from "@/lib/rbac";
import ServersList, { type ServerSummary } from "@/components/ServersList";
import { displayName } from "@/lib/display-name";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { ago } from "@/lib/relative-time";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";

const PREVIEW_LENGTH = 90;

/** One line of a message for the list: its start, on one line. */
function preview(content: string) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH).trimEnd()}...` : line;
}

/**
 * The app's home: the servers the person belongs to, the one with the newest message first. A person with none gets
 * the first-run screen (create a server, or join one with an invite).
 */
export default async function ServersPage({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "servers"));
    return null;
  }

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  const { t } = getT(lang);
  const now = new Date();

  const memberships = await prisma.member.findMany({
    where: { userId: user.id },
    include: {
      server: {
        include: {
          _count: {
            select: { members: true },
          },
          messages: {
            orderBy: [{ sentAt: "desc" }, { sequence: "desc" }],
            take: 1,
            select: {
              content: true,
              sentAt: true,
              member: { select: { user: { select: PUBLIC_USER_SELECT } } },
            },
          },
        },
      },
    },
  });

  // The server with the newest message first; a server nobody has written in yet sorts by the day the person joined.
  const servers: ServerSummary[] = memberships
    .map((m) => {
      const last = m.server.messages[0];
      return {
        at: (last?.sentAt ?? m.createdAt).getTime(),
        summary: {
          id: m.server.id,
          name: m.server.name,
          ...(roleCanShareInvite(m.role) && { inviteCode: m.server.inviteCode }),
          isRestricted: m.server.isRestricted,
          memberCount: m.server._count.members,
          role: m.role,
          last: last
            ? {
                author: last.member ? toPublicUser(last.member.user).name : t.chat.deletedUser,
                text: preview(last.content),
                ago: ago(last.sentAt, now, t.dateLocale),
              }
            : null,
        },
      };
    })
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.summary);

  return (
    <div className="page">
      <ServersList initialServers={servers} firstName={displayName(user).split(/\s+/)[0]} />
    </div>
  );
}
