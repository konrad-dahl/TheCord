import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { qualifying } from "@/lib/e2ee-server/removal";
import { uuidSchema } from "@/lib/e2ee-server/schemas";
import { unfinishedFor } from "@/lib/e2ee-server/unfinished";
import { isServerMember, notFound, num, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ serverId: string }>;
}

/** The latest restart of each group this member could read when it happened; a person who joined after it is told nothing. */
async function restartsSeenBy(serverId: string, userId: string) {
  const closed = await prisma.e2eeGroup.findMany({ where: { serverId, restartedAt: { not: null } }, orderBy: { restartedAt: "desc" } });
  if (closed.length === 0) return [];
  const member = await prisma.member.findFirst({ where: { serverId, userId }, select: { createdAt: true } });
  const seen = new Set<string | null>();
  const out: { channelId: string | null; at: string }[] = [];
  for (const g of closed) {
    const channelId = g.closedChannelId;
    if (seen.has(channelId)) continue;
    seen.add(channelId);
    if (member?.createdAt && member.createdAt > g.restartedAt!) continue;
    if ((await qualifying(prisma, g, [userId])).has(userId)) out.push({ channelId, at: g.restartedAt!.toISOString() });
  }
  return out;
}

/**
 * GET /api/e2ee/servers/[serverId]/groups?deviceId=<id>
 * The open groups of a server the caller may ask to join, for a person who is a member of it: { groups: [{ groupId, channelId,
 * epoch }] }, the group of the whole server (`channelId: null`, the oldest one) and the group of each private channel the caller
 * is listed on. This is how a person whose join request was approved finds the group to ask into (`POST .../pending-joins`);
 * the groups of channels they are not listed on are not named. A person outside the server gets 404. With a `deviceId`, a group
 * that nobody finished and that this device of the caller may finish or replace if it does not hold it (unfinished.ts) also says
 * `unfinished: true`; no other group has the field. Where the owner has restarted a group the caller could read, and the caller
 * was a member then, the answer also has `restarted: [{ channelId, at }]` with the latest restart of each.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { serverId } = await context.params;
    if (!(await isServerMember(user.id, serverId))) return notFound("Server not found");
    const rows = await prisma.e2eeGroup.findMany({ where: { serverId, closedAt: null }, orderBy: { createdAt: "asc" } });
    const wide = rows.find((g) => !g.channelId);
    const mine = [];
    for (const g of rows.filter((g) => g.channelId)) if ((await qualifying(prisma, g, [user.id])).has(user.id)) mine.push(g);
    const deviceId = uuidSchema.safeParse(new URL(req.url).searchParams.get("deviceId"));
    const groups = [];
    for (const g of [...(wide ? [wide] : []), ...mine]) {
      const unfinished = deviceId.success && (await unfinishedFor(prisma, g, user.id, deviceId.data));
      groups.push({ groupId: g.id, channelId: g.channelId, epoch: num(g.epoch), ...(unfinished ? { unfinished: true } : {}) });
    }
    const restarted = await restartsSeenBy(serverId, user.id);
    return NextResponse.json({ groups, ...(restarted.length ? { restarted } : {}) });
  } catch (error) {
    return serverError("GET /api/e2ee/servers/[serverId]/groups", error);
  }
});
