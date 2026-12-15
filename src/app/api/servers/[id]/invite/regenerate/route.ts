import { NextRequest, NextResponse } from "next/server";
import { nanoid } from "nanoid";
import { Prisma } from "@prisma/client";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite } from "@/lib/rbac";
import { writeAudit } from "@/lib/moderation-db";
import { guardMutation } from "@/lib/same-origin";

/** How often a new code is drawn when the unique index refuses one that is taken. */
const ATTEMPTS = 3;

/**
 * POST /api/servers/[id]/invite/regenerate
 * Replace the server's invite code with a new one; the old link stops working at once (the invite page looks the code up
 * on every visit). Returns `{ inviteCode }`. One audit entry, INVITE_REGENERATED, in the same transaction as the change.
 * Authorization: the rule that shows the link, Owner and Moderator (403 for anyone else, a guest and a stranger alike).
 */
export const POST = guardMutation(withStorableParams(async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: serverId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }

    // Destructive: a proof of the second factor younger than ten minutes, and never an impersonated session
    const stale = await requireFreshProof(user, request.headers);
    if (stale) return stale;

    if (!(await canGenerateInvite(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only owners and moderators can replace the invite link" }, { status: 403 });
    }

    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const server = await prisma.$transaction(async (tx) => {
          const updated = await tx.server.update({ where: { id: serverId }, data: { inviteCode: nanoid(10) }, select: { inviteCode: true } });
          await writeAudit(tx, { serverId, action: "INVITE_REGENERATED", actorId: user.id, targetId: null });
          return updated;
        });
        return NextResponse.json({ inviteCode: server.inviteCode });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          // A code that is already some server's: the unique index refuses it and a new one is drawn
          if (error.code === "P2002" && attempt < ATTEMPTS) continue;
          // The server was deleted between the check and the update
          if (error.code === "P2025") return NextResponse.json({ error: "Server not found" }, { status: 404 });
        }
        throw error;
      }
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  } catch (error) {
    console.error("POST /api/servers/[id]/invite/regenerate error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
