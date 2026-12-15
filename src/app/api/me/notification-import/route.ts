import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/read-body";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { importMutedSchema } from "@/lib/validations/notification-settings";
import { publishToUsers } from "@/lib/realtime/direct";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/me/notification-import { mutedServers: string[] }
 * Moves the old browser-only list of muted servers into the caller's account. For each server in the list that the
 * caller is a member of and has no default for yet, the default becomes MUTED; a server they already chose a level for
 * keeps it, and an id that is not one of their servers is ignored. Answers with how many servers were muted. The
 * browser deletes its list once this answers, so the account is the only place the setting lives.
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const validation = importMutedSchema.safeParse(read.data);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }

    const memberships = await prisma.member.findMany({
      where: { userId: user.id, serverId: { in: [...new Set(validation.data.mutedServers)] } },
      select: { id: true, serverId: true },
    });
    const chosen = await prisma.notificationSetting.findMany({
      where: { channelId: null, memberId: { in: memberships.map((m) => m.id) } },
      select: { memberId: true },
    });
    const have = new Set(chosen.map((row) => row.memberId));
    const fresh = memberships.filter((m) => !have.has(m.id));
    if (fresh.length > 0) {
      await prisma.notificationSetting.createMany({
        data: fresh.map((m) => ({ memberId: m.id, channelId: null, level: "MUTED" as const })),
        skipDuplicates: true,
      });
      for (const m of fresh) publishToUsers([user.id], { type: "notifications.changed", serverId: m.serverId });
    }

    return NextResponse.json({ muted: fresh.length });
  } catch (error) {
    console.error("POST /api/me/notification-import error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
