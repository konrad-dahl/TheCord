import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isAttachmentId } from "@/lib/attachments";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/attachments/[id]/sent
 * The uploader says that the encrypted message naming this file has been stored. Until then the file is a waiting upload (only
 * the uploader reads it, and it is removed after a day); from then on the conversation's other person reads it and the sweep
 * leaves it. Only for a file of an encrypted conversation and only by its uploader: anything else answers 404. Saying it twice is fine.
 */
export const POST = guardMutation(withStorableParams(async function POST(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const off = e2eeOff();
    if (off) return off;

    const { id } = await context.params;
    if (!isAttachmentId(id)) return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    const found = await prisma.attachment.findUnique({ where: { id }, select: { id: true, uploaderId: true, e2ee: true, e2eeSentAt: true } });
    if (!found || found.uploaderId !== user.id || !found.e2ee) return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    if (!found.e2eeSentAt) await prisma.attachment.updateMany({ where: { id, uploaderId: user.id, e2ee: true, e2eeSentAt: null }, data: { e2eeSentAt: new Date() } });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("POST /api/attachments/[id]/sent error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
