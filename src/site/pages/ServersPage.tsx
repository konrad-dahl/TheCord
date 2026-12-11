import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import ServersList from "@/components/ServersList";
import type { Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

export default async function ServersPage({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "servers"));
    return null;
  }

  const memberships = await prisma.member.findMany({
    where: { userId: user.id },
    include: {
      server: {
        include: {
          _count: {
            select: { members: true },
          },
        },
      },
    },
  });

  const servers = memberships.map((m) => ({
    id: m.server.id,
    name: m.server.name,
    inviteCode: m.server.inviteCode,
    isRestricted: m.server.isRestricted,
    memberCount: m.server._count.members,
    role: m.role,
  }));

  return (
    <div className="page">
      <ServersList initialServers={servers} />
    </div>
  );
}
