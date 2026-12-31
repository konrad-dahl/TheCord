import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { isServerOwner } from "@/lib/rbac";
import { writeAudit } from "@/lib/moderation-db";
import { guardMutation } from "@/lib/same-origin";
import { publishToUsers } from "@/lib/realtime/direct";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { uuidSchema } from "@/lib/e2ee-server/schemas";
import { qualifying, restartGroup } from "@/lib/e2ee-server/removal";
import { MODERATION_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";

const restartSchema = z.strictObject({
  acknowledged: z.literal(true, { error: "Confirm that you understood what a restart loses" }),
  groupId: uuidSchema,
});

const notOwner = () => NextResponse.json({ error: "Forbidden: Only the server owner can restart the encryption" }, { status: 403 });

/**
 * POST /api/servers/[id]/e2ee/restart  { acknowledged: true, groupId }
 * The owner restarts a broken encrypted group, of the server or of one of its private channels (listed on it or not). The
 * group is closed for good (`restartGroup` in src/lib/e2ee-server/removal.ts): it takes no commit and no message, what it holds
 * can still be fetched by the devices that were in it, and an owner's or a moderator's device makes a new group in its place
 * (`POST /api/e2ee/groups`). Needs a proof of the second factor younger than ten minutes. One audit entry, E2EE_RESTART, in
 * the same transaction. The people the group was for are told on their own streams (`e2ee.group.restarted`). Owner only (403);
 * 409 `no_open_group` for a group that is closed already or is not this server's; 404 while the encryption is off.
 */
export const POST = guardMutation(withStorableParams(async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: serverId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    const tooMany = await storedRateRefusal("moderation", user.id, MODERATION_RATE);
    if (tooMany) return tooMany;
    const off = e2eeOff();
    if (off) return off;
    const stale = await requireFreshProof(user, request.headers);
    if (stale) return stale;
    if (!(await isServerOwner(user.id, serverId))) return notOwner();

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const parsed = restartSchema.safeParse(read.data);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });

    const group = await prisma.$transaction(async (tx) => {
      const open = await tx.e2eeGroup.findFirst({ where: { id: parsed.data.groupId, serverId, closedAt: null } });
      if (!open || !(await restartGroup(tx, open))) return null;
      await writeAudit(tx, { serverId, action: "E2EE_RESTART", actorId: user.id, targetId: null });
      return open;
    });
    if (!group) return NextResponse.json({ error: "no_open_group" }, { status: 409 });

    const members = (await prisma.member.findMany({ where: { serverId }, select: { userId: true } })).map((m) => m.userId);
    const audience = group.channelId ? [...(await qualifying(prisma, group, members)).keys(), user.id] : members;
    publishToUsers(audience, { type: "e2ee.group.restarted", serverId });
    return NextResponse.json({ restarted: true });
  } catch (error) {
    console.error("POST /api/servers/[id]/e2ee/restart error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
