import { NextRequest, NextResponse } from "next/server";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { receivePicture } from "@/lib/picture-route";
import { removeStoredFiles } from "@/lib/uploads";
import { guardMutation } from "@/lib/same-origin";
import { AVATAR_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";

/** The id of the file the person's picture has now, taken with the row locked so two changes at once cannot both remove the same old file. */
async function swapAvatar(userId: string, next: { id: string; contentType: string; size: number } | null): Promise<string | null> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ avatarId: string | null }[]>`SELECT "avatarId" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    await tx.user.update({
      where: { id: userId },
      data: next ? { avatarId: next.id, avatarType: next.contentType, avatarSize: next.size } : { avatarId: null, avatarType: null, avatarSize: null },
    });
    return rows[0]?.avatarId ?? null;
  });
}

/**
 * PUT /api/user/avatar
 * Set the signed-in person's profile picture. The body is the picture itself (png, jpeg, gif or webp, up to 2 MB, found
 * from its bytes; see src/lib/picture-route.ts). It replaces the old one: the old file is removed once the row points at
 * the new one. Answers `{ avatarId }`. A person may set AVATAR_RATE pictures in a window (lib/limits.ts, counted in the
 * database); the next answers 429 with `Retry-After` before the body is read.
 */
export const PUT = guardMutation(async function PUT(request: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(request.headers, { outsideProxy: true });
    if (refusal) return refusal;
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Counted before a byte is read: a person past the limit makes the server write nothing
    const tooMany = await storedRateRefusal("avatar", user.id, AVATAR_RATE);
    if (tooMany) return tooMany;

    const received = await receivePicture(request);
    if (received instanceof NextResponse) return received;

    let previous: string | null;
    try {
      previous = await swapAvatar(user.id, received);
    } catch (error) {
      // No row points at the file, so it could never be served: do not leave it on the disk
      await removeStoredFiles([received.id]);
      throw error;
    }
    if (previous) await removeStoredFiles([previous]);

    return NextResponse.json({ avatarId: received.id });
  } catch (error) {
    console.error("PUT /api/user/avatar error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}, { upload: true });

/**
 * DELETE /api/user/avatar
 * Take the picture away: the person is shown with the letter again, and the file is removed.
 */
export const DELETE = guardMutation(async function DELETE(request: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(request.headers, { outsideProxy: true });
    if (refusal) return refusal;
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const previous = await swapAvatar(user.id, null);
    if (previous) await removeStoredFiles([previous]);
    return NextResponse.json({ avatarId: null });
  } catch (error) {
    console.error("DELETE /api/user/avatar error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}, { upload: true });
