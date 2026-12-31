import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getReadableAttachment } from "@/lib/rbac";
import { isAttachmentId } from "@/lib/attachments";
import { UNKNOWN_TYPE } from "@/lib/file-type";
import { openStored, removeStoredFiles } from "@/lib/uploads";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/attachments/[id]
 * The file of an attachment. There is no public path to the folder the files are stored in: this route is the only way
 * to a file, and it asks on every request whether this person may read the channel or the conversation it was uploaded for (for
 * a file whose message was not stored yet, only whoever uploaded it; see getReadableAttachment). Everyone else, and an id that
 * does not exist, gets the same 404, so an id tells nothing.
 *
 * What is stored is ciphertext, so every file is sent as `application/octet-stream` with `Content-Disposition: attachment`: a
 * browser that is given the address saves it and never runs it. The header `X-Content-Type-Options: nosniff` is on every answer.
 * The answer is private and must be revalidated, and the validator is the id (a file never changes), so a browser asks
 * every time and is answered 304 without the bytes once the check has passed.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await context.params;
    const attachment = isAttachmentId(id) ? await getReadableAttachment(user.id, id) : null;
    if (!attachment) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    const etag = `"${attachment.id}"`;
    const common: Record<string, string> = {
      ETag: etag,
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      // If the address is ever opened as a page, it can run nothing and load nothing
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };

    if (req.headers.get("if-none-match") === etag) {
      return new NextResponse(null, { status: 304, headers: common });
    }

    const stream = await openStored(attachment.id);
    if (!stream) {
      console.error(`The file of attachment ${attachment.id} is missing from the uploads folder`);
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    return new NextResponse(stream, {
      status: 200,
      headers: {
        ...common,
        "Content-Type": UNKNOWN_TYPE,
        "Content-Disposition": 'attachment; filename="encrypted"',
        "Content-Length": String(attachment.size),
      },
    });
  } catch (error) {
    console.error("GET /api/attachments/[id] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});

/**
 * DELETE /api/attachments/[id]
 * Delete a file one uploaded: the composer's remove button, and the uploader's device when the message naming the file was
 * deleted. Only the person who uploaded it; anything else answers 404. The server cannot tie a file to its message, so it is the
 * uploader's to delete at any time.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await context.params;
    if (!isAttachmentId(id)) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    const { count } = await prisma.attachment.deleteMany({ where: { id, uploaderId: user.id } });
    if (count === 0) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }
    await removeStoredFiles([id]);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/attachments/[id] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
