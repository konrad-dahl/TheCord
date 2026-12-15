import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canGenerateInvite } from "@/lib/rbac";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";

/**
 * GET /api/servers/[id]/join-requests
 * The people waiting to join a server that asks for approval, oldest first: `{ requests: [{ userId, name, avatarId,
 * requestedAt }], requireApproval }` (the public shape of a person, never an address). Authorization: the owner and the
 * moderators, the rule that shows the invite link; anyone else, a guest and a stranger alike, is refused with 403. A refused
 * request is not in the list.
 */
export const GET = withStorableParams(async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: serverId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    if (!(await canGenerateInvite(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only owners and moderators can read the join requests" }, { status: 403 });
    }
    const [server, rows] = await Promise.all([
      prisma.server.findUnique({ where: { id: serverId }, select: { requireApproval: true } }),
      prisma.joinRequest.findMany({
        where: { serverId, status: "PENDING" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { createdAt: true, user: { select: PUBLIC_USER_SELECT } },
      }),
    ]);
    if (!server) return NextResponse.json({ error: "Server not found" }, { status: 404 });
    return NextResponse.json({
      requireApproval: server.requireApproval,
      requests: rows.map((row) => ({ ...pendingOf(row.user), requestedAt: row.createdAt.toISOString() })),
    });
  } catch (error) {
    console.error("GET /api/servers/[id]/join-requests error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});

function pendingOf(user: Parameters<typeof toPublicUser>[0]) {
  const person = toPublicUser(user);
  return { userId: person.id, name: person.name, avatarId: person.avatarId };
}
