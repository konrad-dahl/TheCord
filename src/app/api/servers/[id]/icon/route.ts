import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canEditServer } from "@/lib/rbac";
import { receivePicture } from "@/lib/picture-route";
import { removeStoredFiles } from "@/lib/uploads";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** The id of the file the server's icon had, taken with the row locked so two changes at once cannot both remove the same file. Null when the server is gone. */
async function swapIcon(serverId: string, next: { id: string; contentType: string; size: number } | null): Promise<{ previous: string | null; found: boolean }> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ iconId: string | null }[]>`SELECT "iconId" FROM "Server" WHERE "id" = ${serverId} FOR UPDATE`;
    if (rows.length === 0) return { previous: null, found: false };
    await tx.server.update({
      where: { id: serverId },
      data: next ? { iconId: next.id, iconType: next.contentType, iconSize: next.size } : { iconId: null, iconType: null, iconSize: null },
    });
    return { previous: rows[0].iconId, found: true };
  });
}

/**
 * PUT /api/servers/[id]/icon
 * Set the server's icon: the body is the picture itself (png, jpeg, gif or webp, up to 2 MB, found from its bytes).
 * Authorization: Owner only. It replaces the old icon, whose file is removed once the row points at the new one.
 * Answers `{ iconId }`.
 */
export const PUT = guardMutation(withStorableParams(async function PUT(request: NextRequest, context: RouteContext) {
  try {
    const { id: serverId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers, { outsideProxy: true });
    if (refusal) return refusal;
    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }
    // Before a byte of the body is taken
    if (!(await canEditServer(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only the server owner can edit settings" }, { status: 403 });
    }

    const received = await receivePicture(request);
    if (received instanceof NextResponse) return received;

    let swapped: { previous: string | null; found: boolean };
    try {
      swapped = await swapIcon(serverId, received);
    } catch (error) {
      await removeStoredFiles([received.id]);
      throw error;
    }
    if (!swapped.found) {
      await removeStoredFiles([received.id]);
      return NextResponse.json({ error: "Server not found" }, { status: 404 });
    }
    if (swapped.previous) await removeStoredFiles([swapped.previous]);

    return NextResponse.json({ iconId: received.id });
  } catch (error) {
    console.error("PUT /api/servers/[id]/icon error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}), { upload: true });

/**
 * DELETE /api/servers/[id]/icon
 * Take the icon away; the server is shown with the first letter of its name again. Authorization: Owner only.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const { id: serverId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers, { outsideProxy: true });
    if (refusal) return refusal;
    if (!user) {
      return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    }
    if (!(await canEditServer(user.id, serverId))) {
      return NextResponse.json({ error: "Forbidden: Only the server owner can edit settings" }, { status: 403 });
    }

    const { previous } = await swapIcon(serverId, null);
    if (previous) await removeStoredFiles([previous]);
    return NextResponse.json({ iconId: null });
  } catch (error) {
    console.error("DELETE /api/servers/[id]/icon error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}), { upload: true });
