import { shownName, sealedOnWire } from "@/lib/sealed-names";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { roleCanShareInvite } from "@/lib/rbac";
import { inviteSummary, liveInvitesInclude } from "@/lib/invites";
import { waitingCounts } from "@/lib/join-waiting";
import { displayName } from "@/lib/display-name";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import type { ServerSummary, ServersPage } from "./types";

/**
 * The app's home: the servers the person belongs to, the one joined last first. The server cannot see who wrote in one, so it says
 * nothing of the newest message. For a person who is signed in, has shown the second factor and has accepted the terms.
 */
export async function loadServersPage(user: User): Promise<ServersPage> {
  const memberships = await prisma.member.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    include: {
      server: {
        include: {
          _count: {
            select: { members: true },
          },
          invites: liveInvitesInclude(),
        },
      },
    },
  });

  const waiting = await waitingCounts(memberships);
  const servers: ServerSummary[] = memberships.map((m) => ({
    id: m.server.id,
    name: shownName(m.server),
    ...(m.server.nameSealed && { nameSealed: sealedOnWire(m.server.nameSealed)! }),
    ...(roleCanShareInvite(m.role) && inviteSummary(m.server.invites)),
    isRestricted: m.server.isRestricted,
    description: m.server.description,
    iconId: m.server.iconId,
    memberCount: m.server._count.members,
    ...(m.server.id in waiting && { waiting: waiting[m.server.id] }),
    role: m.role,
    encrypted: e2eeEnabled(),
  }));

  return { kind: "ok", viewerId: user.id, firstName: displayName(user).split(/\s+/)[0], servers };
}
