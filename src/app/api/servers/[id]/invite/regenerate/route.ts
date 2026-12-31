import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite } from "@/lib/rbac";
import { writeAudit } from "@/lib/moderation-db";
import { guardMutation } from "@/lib/same-origin";
import { readJson } from "@/lib/read-body";
import { newInviteSchema } from "@/lib/validations/invite";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { DEFAULT_INVITE_EXPIRY, INVITE_EXPIRIES, newInviteToken, toInviteView } from "@/lib/invites";
import { MODERATION_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";

/**
 * POST /api/servers/[id]/invite/regenerate  (body, all optional: `{ expiresIn, maxUses }`)
 * Replace the server's invites with a new one: every invite that still admits people stops working at once (they are marked
 * replaced; the invite page looks the token up on every visit), and the new one expires after `expiresIn` ("1h", "1d", "7d"
 * the default, or "30d") and admits `maxUses` people at most (a whole number, null or left out for no limit). Returns
 * `{ inviteCode, inviteExpiresAt, inviteMaxUses, inviteUses }`, where `inviteCode` is the secret of the new link (it belongs
 * in the fragment of the address, /invite#<inviteCode>). One audit entry, INVITE_REGENERATED, in the same transaction as the change.
 * With `E2EE_ENABLED=true` the body may also carry `preview`, the card of the link (the server's name) sealed in the browser under a
 * key that is in the fragment next to the token (src/lib/e2ee/invite.ts); the server keeps the bytes and never the key, and the
 * preview of the link answers with them in place of the name. Without the switch a `preview` is a 400.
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
    const tooMany = await storedRateRefusal("moderation", user.id, MODERATION_RATE);
    if (tooMany) return tooMany;

    // Destructive: a proof of the second factor younger than ten minutes, and never an impersonated session
    const stale = await requireFreshProof(user, request.headers);
    if (stale) return stale;

    if (!(await canGenerateInvite(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only owners and moderators can replace the invite link" }, { status: 403 });
    }

    // The body is optional: a press with nothing in it asks for the defaults (a week, no limit)
    let options: { expiresIn?: keyof typeof INVITE_EXPIRIES; maxUses?: number | null; preview?: Buffer } = {};
    if ((await request.clone().text()).trim() !== "") {
      const read = await readJson(request);
      if (!read.ok) return read.response;
      const parsed = newInviteSchema.safeParse(read.data);
      if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
      options = parsed.data;
      if (options.preview && !e2eeEnabled()) return NextResponse.json({ error: "A sealed preview is not available" }, { status: 400 });
    }
    const lifetime = INVITE_EXPIRIES[options.expiresIn ?? DEFAULT_INVITE_EXPIRY];

    try {
      const invite = await prisma.$transaction(async (tx) => {
        const now = new Date();
        await tx.invite.updateMany({ where: { serverId, revokedAt: null }, data: { revokedAt: now } });
        const created = await tx.invite.create({
          data: {
            serverId,
            token: newInviteToken(),
            createdById: user.id,
            expiresAt: new Date(now.getTime() + lifetime * 1000),
            maxUses: options.maxUses ?? null,
            ...(options.preview ? { preview: options.preview } : {}),
          },
        });
        await writeAudit(tx, { serverId, action: "INVITE_REGENERATED", actorId: user.id, targetId: null });
        return created;
      });
      return NextResponse.json(toInviteView(invite));
    } catch (error) {
      // The server was deleted between the check and the write (the invite's foreign key)
      if (typeof error === "object" && error !== null && "code" in error && (error.code === "P2003" || error.code === "P2025")) {
        return NextResponse.json({ error: "Server not found" }, { status: 404 });
      }
      throw error;
    }
  } catch (error) {
    console.error("POST /api/servers/[id]/invite/regenerate error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
