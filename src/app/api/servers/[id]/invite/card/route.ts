import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite } from "@/lib/rbac";
import { guardMutation } from "@/lib/same-origin";
import { readJson } from "@/lib/read-body";
import { inviteCardSchema } from "@/lib/validations/invite";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { toInviteView } from "@/lib/invites";

/**
 * PUT /api/servers/[id]/invite/card  (body: `{ inviteCode, preview }`)
 * Give a link that has no card its card: the server's name, sealed in the browser of an owner or a moderator (src/lib/e2ee/invite.ts).
 * The link a server is made with is older than its sealed name, so it starts without one. A card is written once and never replaced:
 * the answer is the invite as it stands, `{ inviteCode, inviteExpiresAt, inviteMaxUses, inviteUses, invitePreview }`, with the card that
 * was there first. It changes nothing about whom the link admits or for how long, so it asks for no fresh proof and writes no audit entry.
 * 404 for a link that is not this server's, has been replaced or has expired, for a server whose name is not sealed, and while the encryption is off.
 * Authorization: the rule that shows the link, Owner and Moderator (403 for anyone else, a guest and a stranger alike).
 */
export const PUT = guardMutation(withStorableParams(async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: serverId } = await context.params;

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }
    if (!(await canGenerateInvite(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only owners and moderators can replace the invite link" }, { status: 403 });
    }

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const parsed = inviteCardSchema.safeParse(read.data);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

    const link = { token: parsed.data.inviteCode, serverId, revokedAt: null, expiresAt: { gt: new Date() } };
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { nameSealed: true } });
    if (e2eeEnabled() && server?.nameSealed) {
      // Only an empty place is filled, in one write, so two devices at once leave one card
      await prisma.invite.updateMany({ where: { ...link, preview: null }, data: { preview: parsed.data.preview } });
      const invite = await prisma.invite.findFirst({ where: link });
      if (invite) return NextResponse.json(toInviteView(invite));
    }
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  } catch (error) {
    console.error("PUT /api/servers/[id]/invite/card error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
