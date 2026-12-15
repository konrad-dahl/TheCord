import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { blockedIdsOf, listBlocked } from "@/lib/blocks";
import { sharesServer } from "@/lib/direct";
import { blockUserSchema } from "@/lib/validations/report";
import { Prisma } from "@prisma/client";
import { guardMutation } from "@/lib/same-origin";

/**
 * GET /api/blocks
 * The people the caller has blocked, newest block first, in the public shape (an id and a name), and their ids. Nobody
 * else's blocks are readable: the list is the caller's own, and the blocked person is told nothing.
 */
export async function GET() {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const [blocks, ids] = await Promise.all([listBlocked(user.id), blockedIdsOf(user.id)]);
    return NextResponse.json({ blocks, ids });
  } catch (error) {
    console.error("GET /api/blocks error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/blocks { userId }
 * Block a person: 201 with the block, 200 when it already stood. Never oneself (400), and only a person the caller shares
 * a server or a conversation with (404 otherwise, the same answer as for an id that does not exist).
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const validation = blockUserSchema.safeParse(read.data);
    if (!validation.success) return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    const blockedId = validation.data.userId;

    if (blockedId === user.id) return NextResponse.json({ error: "You cannot block yourself" }, { status: 400 });

    // Someone the caller already blocked can be blocked again whatever they share now; anyone else has to be known to them
    const standing = await prisma.userBlock.findFirst({ where: { blockerId: user.id, blockedId }, select: { id: true } });
    if (standing) return NextResponse.json({ block: { userId: blockedId } }, { status: 200 });

    const [one, two] = user.id < blockedId ? [user.id, blockedId] : [blockedId, user.id];
    const known = (await sharesServer(user.id, blockedId)) || (await prisma.conversation.findFirst({ where: { userOneId: one, userTwoId: two }, select: { id: true } })) !== null;
    if (!known) return NextResponse.json({ error: "User not found" }, { status: 404 });

    try {
      await prisma.userBlock.create({ data: { blockerId: user.id, blockedId }, select: { id: true } });
    } catch (error) {
      // Two presses at once: the unique pair let one through, and this one finds the block already there
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      return NextResponse.json({ block: { userId: blockedId } }, { status: 200 });
    }
    return NextResponse.json({ block: { userId: blockedId } }, { status: 201 });
  } catch (error) {
    console.error("POST /api/blocks error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
