import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { KEY_LOG_PAGE_MAX } from "@/lib/e2ee-server/limits";
import { mayReadKeyLog, notFound, num, queryInt, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ userId: string }>;
}

/**
 * GET /api/e2ee/users/[userId]/key-log?after=<seq>&limit=<n>
 * A person's key log in order, from the entry after `after` (default 0), for the person, for those who share a server
 * with them and for the owner and the moderators of a server they ask to join: { entries: [{ seq, prevHash, entry, hash, createdAt }], hasMore }. The reader checks the chain and the signatures;
 * the server only keeps the bytes.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { userId } = await context.params;
    const url = new URL(req.url);
    const after = queryInt(url, "after", 0, Number.MAX_SAFE_INTEGER);
    const limit = queryInt(url, "limit", KEY_LOG_PAGE_MAX, KEY_LOG_PAGE_MAX);
    if (after === null || limit === null || limit < 1) return refuse("Invalid query", 400);
    if (!(await mayReadKeyLog(user.id, userId))) return notFound("Person not found");

    const rows = await prisma.e2eeKeyLogEntry.findMany({ where: { userId, seq: { gt: BigInt(after) } }, orderBy: { seq: "asc" }, take: limit + 1 });
    return NextResponse.json({
      entries: rows.slice(0, limit).map((r) => ({ seq: num(r.seq), prevHash: encodeBytes(r.prevHash), entry: encodeBytes(r.entry), hash: encodeBytes(r.hash), createdAt: r.createdAt.toISOString() })),
      hasMore: rows.length > limit,
    });
  } catch (error) {
    return serverError("GET /api/e2ee/users/[userId]/key-log", error);
  }
});
