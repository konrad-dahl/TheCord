import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ATTACHMENT_SELECT, cleanFileName, MAX_FILE_BYTES, MAX_PENDING_PER_USER, toAttachmentWire } from "@/lib/attachments";
import { sweepStaleUploads } from "@/lib/attachments-db";
import { canReadChannel } from "@/lib/channel-access";
import { sniffType } from "@/lib/file-type";
import { rateRefusal, UPLOAD_RATE } from "@/lib/limits";
import { EmptyUploadError, removeStoredFiles, storeUpload, UploadTooLargeError } from "@/lib/uploads";

/** Where an upload is for: the channel or the conversation whose composer holds it. */
export type UploadPlace = { channelId: string; conversationId?: never } | { conversationId: string; channelId?: never };

/** The error text for a file over the limit; the Swedish text is in the dictionary's error list. */
export const TOO_LARGE = "The file is larger than 25 MB";

/**
 * The part of an upload the two upload routes share, once each has checked that the person may write in its place.
 * For a channel it asks once more whether the person may read it (canReadChannel), so a file can never be put in a
 * private channel by someone it is closed to, whatever route calls this; the answer is 404 "Channel not found".
 *
 * The request body is the file itself, not a form: `POST ...?name=<file name>` with the bytes as the body. That is what
 * lets the server refuse a file that is too large before it has taken it. A declared Content-Length over the limit is
 * answered 413 without reading a byte; a body that is longer than it declared, or declared nothing (chunked), is counted
 * as it is written to disk and stops at the limit (see storeUpload). The type the client sends is never read; the type
 * is found from the bytes.
 *
 * The file lands on no message yet. It is the person's own until a message claims it: until then only they can read it,
 * and one that is never sent is removed after a day by the next upload's sweep.
 */
export async function receiveUpload(req: NextRequest, uploaderId: string, place: UploadPlace): Promise<NextResponse> {
  // Before a byte is read, and before the database is asked anything: a person may start UPLOAD_RATE uploads in a window,
  // in channels and conversations together
  const tooFast = rateRefusal("upload", uploaderId, UPLOAD_RATE);
  if (tooFast) return tooFast;
  if (place.channelId && !(await canReadChannel(uploaderId, place.channelId))) {
    return NextResponse.json({ error: "Channel not found" }, { status: 404 });
  }

  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
    return NextResponse.json({ error: TOO_LARGE }, { status: 413 });
  }
  if (!req.body) {
    return NextResponse.json({ error: "The file is empty" }, { status: 400 });
  }

  // An upload that was never sent is removed here, so it does not count against the limit below
  await sweepStaleUploads();
  const waiting = await prisma.attachment.count({ where: { uploaderId, messageId: null, directMessageId: null } });
  if (waiting >= MAX_PENDING_PER_USER) {
    return NextResponse.json({ error: "Too many files are waiting to be sent" }, { status: 429 });
  }

  const name = cleanFileName(new URL(req.url).searchParams.get("name") ?? "");
  const id = randomUUID();

  let stored: { size: number; head: Uint8Array };
  try {
    stored = await storeUpload(req.body, id);
  } catch (error) {
    if (error instanceof UploadTooLargeError) return NextResponse.json({ error: TOO_LARGE }, { status: 413 });
    if (error instanceof EmptyUploadError) return NextResponse.json({ error: "The file is empty" }, { status: 400 });
    throw error;
  }

  try {
    const row = await prisma.attachment.create({
      data: {
        id,
        fileName: name,
        contentType: sniffType(stored.head),
        size: stored.size,
        uploaderId,
        ...(place.channelId ? { channelId: place.channelId } : { conversationId: place.conversationId }),
      },
      select: ATTACHMENT_SELECT,
    });
    return NextResponse.json({ attachment: toAttachmentWire(row) }, { status: 201 });
  } catch (error) {
    // No row means the file could never be served: do not leave it on the disk
    await removeStoredFiles([id]);
    throw error;
  }
}
