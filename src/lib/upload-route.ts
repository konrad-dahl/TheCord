import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  ATTACHMENT_SELECT,
  cleanFileName,
  MAX_FILE_BYTES,
  MAX_PENDING_PER_USER,
  MIN_FREE_DISK_BYTES,
  toAttachmentWire,
} from "@/lib/attachments";
import { sweepStaleUploads } from "@/lib/attachments-db";
import { canReadChannel } from "@/lib/channel-access";
import { sniffType } from "@/lib/file-type";
import { rateRefusal, UPLOAD_RATE } from "@/lib/limits";
import {
  budgetRefusal,
  DISK_ALMOST_FULL,
  remaining,
  SERVER_BUDGET_REACHED,
  storageUsed,
  USER_BUDGET_REACHED,
  withBudgetLock,
} from "@/lib/storage-budget";
import { ENCRYPTED_FILE_NAME, ENCRYPTED_FILE_TYPE, isBucketSize, MAX_ENCRYPTED_FILE_BYTES } from "@/lib/e2ee-server/files";
import { EmptyUploadError, freeUploadBytes, removeStoredFiles, storeUpload, UploadTooLargeError } from "@/lib/uploads";

/** Where an upload is for: the channel or the conversation whose composer holds it. */
export type UploadPlace = { channelId: string; conversationId?: never; e2ee?: boolean } | { conversationId: string; channelId?: never; e2ee?: boolean };

/** The error text for an encrypted file whose size is not one of the buckets (the browser pads every file to one). */
export const NOT_A_BUCKET = "An encrypted file has to be padded to one of the sizes the app uses";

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
 * Two more things can refuse a file, and both come after the sweep, which gives back what it can. A person who holds
 * MAX_BYTES_PER_USER bytes of files, or a server that holds MAX_BYTES_PER_SERVER, is answered 413 with a JSON error
 * (see src/lib/storage-budget.ts): the check is made before the body is read, with the declared length, then the read is
 * stopped at what is left of the budget, and once more under a lock just before the row is written, so two uploads at
 * once cannot both fit into the last bytes. And while the disk of the uploads folder has less than MIN_FREE_DISK_BYTES
 * free, the answer is 507 and nothing is read; only uploading is refused.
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

  // An encrypted file is ciphertext padded to a bucket: its limit is the last bucket, and it is stored as it comes, never read for a type
  const fileLimit = place.e2ee ? MAX_ENCRYPTED_FILE_BYTES : MAX_FILE_BYTES;
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > fileLimit) {
    return NextResponse.json({ error: TOO_LARGE }, { status: 413 });
  }
  if (!req.body) {
    return NextResponse.json({ error: "The file is empty" }, { status: 400 });
  }

  // An upload that was never sent is removed here, so it does not count against the limit below
  await sweepStaleUploads();
  const waiting = await prisma.attachment.count({ where: { uploaderId, messageId: null, directMessageId: null, e2eeSentAt: null } });
  if (waiting >= MAX_PENDING_PER_USER) {
    return NextResponse.json({ error: "Too many files are waiting to be sent" }, { status: 429 });
  }

  const serverId = place.channelId ? await serverOfChannel(place.channelId) : null;
  const used = await storageUsed(uploaderId, serverId);
  const left = remaining(used);
  const refused = budgetRefusal(used, Number.isFinite(declared) && declared > 0 ? declared : 1);
  if (refused) return NextResponse.json({ error: refused }, { status: 413 });

  const free = await freeUploadBytes();
  if (free !== null && free < MIN_FREE_DISK_BYTES) {
    return NextResponse.json({ error: DISK_ALMOST_FULL }, { status: 507 });
  }

  // The name a person gave is inside the encrypted message; the server is given none and stores a fixed one
  const name = place.e2ee ? ENCRYPTED_FILE_NAME : cleanFileName(new URL(req.url).searchParams.get("name") ?? "");
  const id = randomUUID();

  let stored: { size: number; head: Uint8Array };
  try {
    // The read stops at the file limit, or sooner at what is left of the person's budget or the server's
    stored = await storeUpload(req.body, id, Math.min(fileLimit, left.user, left.server));
  } catch (error) {
    if (error instanceof UploadTooLargeError) {
      // Over the file limit, or over what the budgets leave, whichever was the smaller when the read began
      const budgetLeft = Math.min(left.user, left.server);
      if (budgetLeft < fileLimit) {
        return NextResponse.json({ error: left.user <= left.server ? USER_BUDGET_REACHED : SERVER_BUDGET_REACHED }, { status: 413 });
      }
      return NextResponse.json({ error: TOO_LARGE }, { status: 413 });
    }
    if (error instanceof EmptyUploadError) return NextResponse.json({ error: "The file is empty" }, { status: 400 });
    throw error;
  }

  try {
    // The totals are read again with the file's real size, and the row is written before the next upload reads them
    return await withBudgetLock(uploaderId, serverId, async () => {
      if (place.e2ee && !isBucketSize(stored.size)) {
        await removeStoredFiles([id]);
        return NextResponse.json({ error: NOT_A_BUCKET }, { status: 400 });
      }
      const over = budgetRefusal(await storageUsed(uploaderId, serverId), stored.size);
      if (over) {
        await removeStoredFiles([id]);
        return NextResponse.json({ error: over }, { status: 413 });
      }
      const row = await prisma.attachment.create({
        data: {
          id,
          fileName: name,
          contentType: place.e2ee ? ENCRYPTED_FILE_TYPE : sniffType(stored.head),
          size: stored.size,
          ...(place.e2ee ? { e2ee: true } : {}),
          uploaderId,
          ...(place.channelId ? { channelId: place.channelId } : { conversationId: place.conversationId }),
        },
        select: ATTACHMENT_SELECT,
      });
      return NextResponse.json({ attachment: toAttachmentWire(row) }, { status: 201 });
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
