import type { User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { loadQueue } from "@/lib/reports";
import { mayReadReport } from "@/lib/moderation";
import { isSiteOwner } from "@/lib/site-owner";
import { sealedOnWire, shownName } from "@/lib/sealed-names";
import { bannedOutcome } from "./out";
import type { ReportsPage } from "./types";

export interface ReportsPageParams {
  /** A server's queue has the server's id; the site's own queue (reports outside servers) has none. */
  serverId: string | null;
  /** `show=handled` lists the handled reports; anything else lists the open ones. */
  show?: string | null;
}

/**
 * A queue of reports for a person who is signed in, has shown the second factor and has accepted the terms. The same rule as the
 * route applies: a queue is its readers' alone and the reported person never reads a report. A person who may not read it gets
 * "noAccess" (or "banned" with the reason, for a person the server banned), whether or not the queue holds anything, and no report is read.
 */
export async function loadReportsPage(user: User, params: ReportsPageParams): Promise<ReportsPage> {
  const { serverId } = params;
  const showHandled = params.show === "handled";

  const member = serverId ? await getServerMember(user.id, serverId) : null;
  const allowed = mayReadReport(
    { serverId, targetUserId: null },
    { userId: user.id, role: member?.role ?? null, isSiteOwner: isSiteOwner(user) },
  );
  if (!allowed) {
    if (serverId && !member) return (await bannedOutcome(user.id, serverId)) ?? { kind: "noAccess" };
    return { kind: "noAccess" };
  }

  const server = serverId ? await prisma.server.findUnique({ where: { id: serverId }, select: { name: true, nameSealed: true } }) : null;
  const reports = await loadQueue({ serverId }, user.id, showHandled);
  return { kind: "ok", serverId, viewerId: user.id, serverName: server ? shownName(server) : "", nameSealed: sealedOnWire(server?.nameSealed), showHandled, reports };
}
