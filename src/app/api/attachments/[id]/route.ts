import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getReadableAttachment } from "@/lib/rbac";
import { contentDisposition, isAttachmentId, isImageAttachment } from "@/lib/attachments";
import { UNKNOWN_TYPE } from "@/lib/file-type";
import { openStored, removeStoredFiles } from "@/lib/uploads";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/attachments/[id]
 * The file of an attachment. There is no public path to the folder the files are stored in: this route is the only way
 * to a file, and it asks on every request whether this person may read the message it is on (a member of the channel's
 * server, or a participant of the conversation; for a file not yet sent, only whoever uploaded it). Everyone else, and
 * an id that does not exist, gets the same 404, so an id tells nothing.
 *
 * Only png, jpeg, gif and webp are sent inline, with their own type. Every other file, SVG and HTML included, is sent as
 * `application/octet-stream` with `Content-Disposition: attachment`, so a browser saves it and never runs it; the
 * header `X-Content-Type-Options: nosniff` is on every answer. `?download=1` asks for a download of an image too.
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

    const inline = isImageAttachment({ type: attachment.contentType }) && req.nextUrl.searchParams.get("download") !== "1";
    return new NextResponse(stream, {
      status: 200,
      headers: {
        ...common,
        "Content-Type": isImageAttachment({ type: attachment.contentType }) ? attachment.contentType : UNKNOWN_TYPE,
        "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", attachment.fileName),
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
 * Take back a file that was uploaded and not sent: the composer's remove button. Only the person who uploaded it, and
 * only while it is on no message (a sent file goes with its message). Anything else answers 404. A file of an encrypted
 * conversation is the uploader's to delete whenever they like: its message is ciphertext the server cannot tie to it.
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

    // An encrypted file is on no message row, so the uploader may delete it at any time (the client does when its message is deleted)
    const { count } = await prisma.attachment.deleteMany({
      where: { id, uploaderId: user.id, OR: [{ messageId: null, directMessageId: null, e2ee: false }, { e2ee: true }] },
    });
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
