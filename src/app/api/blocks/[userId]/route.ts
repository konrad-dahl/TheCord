import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ userId: string }>;
}

/**
 * DELETE /api/blocks/[userId]
 * Take back the caller's own block of a person. 200 whether or not there was one, so a repeated press is harmless; the
 * only block it can remove is the caller's (the other direction, a block of the caller, is not theirs to see or lift).
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { userId } = await context.params;
    await prisma.userBlock.deleteMany({ where: { blockerId: user.id, blockedId: userId } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/blocks/[userId] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
