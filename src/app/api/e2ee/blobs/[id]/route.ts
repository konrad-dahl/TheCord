import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { groupFor, notFound, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/e2ee/blobs/[id]
 * The encrypted bytes, as application/octet-stream, for a person with a device in the blob's group. Anyone else gets 404.
 */
export const GET = withStorableParams(async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { id } = await context.params;
    const blob = await prisma.e2eeBlob.findUnique({ where: { id } });
    if (!blob || !(await groupFor(user.id, blob.groupId))) return notFound("Blob not found");
    return new NextResponse(new Uint8Array(blob.data), {
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(blob.data.length), "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
    });
  } catch (error) {
    return serverError("GET /api/e2ee/blobs/[id]", error);
  }
});

/** DELETE /api/e2ee/blobs/[id] — Deletes the blob, for the person who stored it. Anyone else gets 404. */
export const DELETE = guardMutation(withStorableParams(async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { id } = await context.params;
    const removed = await prisma.e2eeBlob.deleteMany({ where: { id, userId: user.id } });
    return removed.count === 1 ? NextResponse.json({ deleted: true }) : notFound("Blob not found");
  } catch (error) {
    return serverError("DELETE /api/e2ee/blobs/[id]", error);
  }
}));
