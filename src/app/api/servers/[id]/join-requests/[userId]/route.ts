import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { canGenerateInvite } from "@/lib/rbac";
import { decideJoinRequest } from "@/lib/invites";
import { guardMutation } from "@/lib/same-origin";
import { readJson } from "@/lib/read-body";
import { joinDecisionSchema } from "@/lib/validations/invite";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { publishToUsers } from "@/lib/realtime/direct";

/**
 * POST /api/servers/[id]/join-requests/[userId]  (body: `{ decision: "accept" | "refuse" }`)
 * An owner or a moderator decides a request. Accepting makes the person a guest of the server and removes the request;
 * refusing keeps it, marked refused, so the person cannot ask again, and what they read stays "waiting". A person who is banned
 * from the server cannot be accepted (409). Answers `{ status: "accepted" | "refused" }`; 404 when that person has no pending
 * request here. Authorization: the owner and the moderators; anyone else gets 403.
 */
export const POST = guardMutation(withStorableParams(async function POST(request: NextRequest, context: { params: Promise<{ id: string; userId: string }> }) {
  try {
    const { id: serverId, userId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    if (!(await canGenerateInvite(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only owners and moderators can decide a join request" }, { status: 403 });
    }
    const read = await readJson(request);
    if (!read.ok) return read.response;
    const parsed = joinDecisionSchema.safeParse(read.data);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

    const result = await decideJoinRequest(serverId, userId, parsed.data.decision, user.id);
    if (!result) return NextResponse.json({ error: "Join request not found" }, { status: 404 });
    if (result.status === "banned") {
      return NextResponse.json({ error: "This person is banned from the server: lift the ban first" }, { status: 409 });
    }
    // The approval is what lets the person's devices ask for a place in the server's groups: they are told on their own stream
    if (result.status === "accepted" && e2eeEnabled()) publishToUsers([userId], { type: "e2ee.join.approved", serverId });
    return NextResponse.json({ status: result.status });
  } catch (error) {
    console.error("POST /api/servers/[id]/join-requests/[userId] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
