import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { MAX_PENDING_PER_USER, MIN_FREE_DISK_BYTES } from "@/lib/attachments";
import { sweepStaleUploads } from "@/lib/attachments-db";
import { canReadChannel } from "@/lib/channel-access";
import { rateRefusal, UPLOAD_RATE } from "@/lib/limits";
import {
  budgetRefusal,
  DISK_ALMOST_FULL,
  holdRoom,
  refusalStatus,
  remaining,
  storageUsed,
  type Usage,
  withBudgetLock,
  withUploadsOnTheWay,
} from "@/lib/storage-budget";
import { isBucketSize, MAX_ENCRYPTED_FILE_BYTES } from "@/lib/e2ee-server/files";
import { EmptyUploadError, freeUploadBytes, removeStoredFiles, storeUpload, UploadTooLargeError } from "@/lib/uploads";

/** Where an upload is for: the channel or the conversation whose composer holds it. */
export type UploadPlace = { channelId: string; conversationId?: never } | { conversationId: string; channelId?: never };

/** The error text for an encrypted file whose size is not one of the buckets (the browser pads every file to one). */
export const NOT_A_BUCKET = "An encrypted file has to be padded to one of the sizes the app uses";

/** The error text for a file over the limit; the Swedish text is in the dictionary's error list. */
export const TOO_LARGE = "The file is larger than 25 MB";

/**
 * The part of an upload the two upload routes share, once each has checked that the person may write in its place.
 * For a channel it asks once more whether the person may read it (canReadChannel), so a file can never be put in a
 * private channel by someone it is closed to, whatever route calls this; the answer is 404 "Channel not found".
 *
 * The request body is the file itself, not a form, and it is ciphertext: the browser sealed it and padded it to one of the
 * size buckets (400 for any other size). Its name, its type and its key are inside the encrypted message, so none is asked for
 * and none is stored. A declared Content-Length over the limit is answered 413 without reading a byte; a body that is longer
 * than it declared, or declared nothing (chunked), is counted as it is written to disk and stops at the limit (see storeUpload).
 *
 * Two more things can refuse a file, and both come after the sweep, which gives back what it can. A person who holds
 * MAX_BYTES_PER_USER bytes of files, or a server that holds MAX_BYTES_PER_SERVER, is answered 413 with a JSON error, and everybody
 * is answered 507 while all files together hold MAX_BYTES_IN_ALL (see src/lib/storage-budget.ts): the check is made before the body is read, with the declared length, then the read is
 * stopped at what is left of the budget, and once more under a lock just before the row is written, so two uploads at
 * once cannot both fit into the last bytes. An upload holds its room in the person's and everybody's total while it is read, so many
 * begun at once cannot write more to the disk than there is room for. And while the disk of the uploads folder has less than MIN_FREE_DISK_BYTES
 * free, the answer is 507 and nothing is read; only uploading is refused.
 *
 * The file is the person's own until they say that the message naming it was stored (POST /api/attachments/[id]/sent): until
 * then only they can read it, and one that is never sent is removed after a day by the next upload's sweep.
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
  if (Number.isFinite(declared) && declared > MAX_ENCRYPTED_FILE_BYTES) {
    return NextResponse.json({ error: TOO_LARGE }, { status: 413 });
  }
  if (!req.body) {
    return NextResponse.json({ error: "The file is empty" }, { status: 400 });
  }

  // An upload that was never sent is removed here, so it does not count against the limit below
  await sweepStaleUploads();
  const waiting = await prisma.attachment.count({ where: { uploaderId, e2ee: true, e2eeSentAt: null } });
  if (waiting >= MAX_PENDING_PER_USER) {
    return NextResponse.json({ error: "Too many files are waiting to be sent" }, { status: 429 });
  }

  const serverId = place.channelId ? await serverOfChannel(place.channelId) : null;
  const used = withUploadsOnTheWay(await storageUsed(uploaderId, serverId), uploaderId);
  const sized = Number.isFinite(declared) && declared > 0;
  const refused = budgetRefusal(used, sized ? declared : 1);
  if (refused) return NextResponse.json({ error: refused }, { status: refusalStatus(refused) });
  // Held from here, with nothing awaited since the totals were read, until the file is in the books or gone
  const left = remaining(used);
  const giveBack = holdRoom(uploaderId, sized ? declared : Math.min(MAX_ENCRYPTED_FILE_BYTES, left.user, left.server, left.all));
  try {
    return await takeIn(req.body, uploaderId, place, serverId, used);
  } finally {
    giveBack();
  }
}

/** Reads the body of an upload whose room is held, and writes its row. `used` is what was in use when it began. */
async function takeIn(body: ReadableStream<Uint8Array>, uploaderId: string, place: UploadPlace, serverId: string | null, used: Usage): Promise<NextResponse> {
  const left = remaining(used);
  const free = await freeUploadBytes();
  if (free !== null && free < MIN_FREE_DISK_BYTES) {
    return NextResponse.json({ error: DISK_ALMOST_FULL }, { status: 507 });
  }

  const id = randomUUID();

  let stored: { size: number };
  try {
    // The read stops at the file limit, or sooner at what is left of the person's budget, the server's or everybody's
    stored = await storeUpload(body, id, Math.min(MAX_ENCRYPTED_FILE_BYTES, left.user, left.server, left.all));
  } catch (error) {
    if (error instanceof UploadTooLargeError) {
      // Over the file limit, or over what the budgets leave, whichever was the smaller when the read began
      const budgetLeft = Math.min(left.user, left.server, left.all);
      const over = budgetLeft < MAX_ENCRYPTED_FILE_BYTES ? budgetRefusal(used, budgetLeft + 1) : null;
      return NextResponse.json({ error: over ?? TOO_LARGE }, { status: over ? refusalStatus(over) : 413 });
    }
    if (error instanceof EmptyUploadError) return NextResponse.json({ error: "The file is empty" }, { status: 400 });
    throw error;
  }

  try {
    // The totals are read again with the file's real size, and the row is written before the next upload reads them
    return await withBudgetLock(uploaderId, serverId, async () => {
      if (!isBucketSize(stored.size)) {
        await removeStoredFiles([id]);
        return NextResponse.json({ error: NOT_A_BUCKET }, { status: 400 });
      }
      const over = budgetRefusal(await storageUsed(uploaderId, serverId), stored.size);
      if (over) {
        await removeStoredFiles([id]);
        return NextResponse.json({ error: over }, { status: refusalStatus(over) });
      }
      const row = await prisma.attachment.create({
        data: {
          id,
          size: stored.size,
          e2ee: true,
          uploaderId,
          ...(place.channelId ? { channelId: place.channelId } : { conversationId: place.conversationId }),
        },
        select: { id: true, size: true },
      });
      return NextResponse.json({ attachment: row }, { status: 201 });
    });
  } catch (error) {
    // No row means the file could never be served: do not leave it on the disk
    await removeStoredFiles([id]);
    throw error;
  }
}

/** The server a channel belongs to, for the server's budget; null when the channel is gone. */
async function serverOfChannel(channelId: string): Promise<string | null> {
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { serverId: true } });
  return channel?.serverId ?? null;
}
