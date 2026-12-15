import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite } from "@/lib/rbac";
import { guardMutation } from "@/lib/same-origin";
import { readJson } from "@/lib/read-body";
import { joinApprovalSchema } from "@/lib/validations/invite";

/**
 * PUT /api/servers/[id]/join-approval  (body: `{ required: boolean }`)
 * Turns approval on or off for a server. With it on, a person who redeems an invite waits in the server's list of join
 * requests until an owner or a moderator accepts them; turning it off lets the people already waiting stay in the list, and
 * every later invite admits at once. It changes nobody's membership. Authorization: the owner and the moderators; anyone
 * else gets 403. Answers `{ requireApproval }`.
 */
export const PUT = guardMutation(withStorableParams(async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: serverId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    if (!(await canGenerateInvite(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only owners and moderators can change whether joining needs approval" }, { status: 403 });
    }
    const read = await readJson(request);
    if (!read.ok) return read.response;
    const parsed = joinApprovalSchema.safeParse(read.data);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

    const updated = await prisma.server.updateMany({ where: { id: serverId }, data: { requireApproval: parsed.data.required } });
    if (updated.count === 0) return NextResponse.json({ error: "Server not found" }, { status: 404 });
    return NextResponse.json({ requireApproval: parsed.data.required });
  } catch (error) {
    console.error("PUT /api/servers/[id]/join-approval error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
