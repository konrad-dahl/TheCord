import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ATTACHMENT_SELECT, PENDING_TTL_MS } from "@/lib/attachments";
import { canReadChannel } from "@/lib/channel-access";
import { removeStoredFiles } from "@/lib/uploads";

/**
 * The database side of the files: finding which ones a delete is about to take with it, and removing the ones nobody
 * sent. The rows go by the foreign keys (a message, a channel, a server, a conversation or an account that goes takes its
 * attachments with it); this is what finds the files that belong to those rows.
 */

/**
 * The ids of the attachments that match, read before the delete that removes their rows. The caller deletes the rows,
 * and then passes the ids to `removeStoredFiles`, once the delete has committed.
 */
export async function attachmentIdsWhere(where: Prisma.AttachmentWhereInput): Promise<string[]> {
  const rows = await prisma.attachment.findMany({ where, select: { id: true } });
  return rows.map((row) => row.id);
}

/** The most uploads one sweep removes, so no request is held up for long by a backlog. */
const SWEEP_BATCH = 50;

/**
 * Remove the uploads that were never sent: attachments older than PENDING_TTL_MS that are on no message. Their rows and
 * their files go. It runs at the start of an upload, which is the one event that makes more of them, so there is no
 * timer: nothing else fills the disk, and a quiet app has nothing to clean. A file a message claims at the same moment
 * is left alone: the row is deleted only if it is still on no message, and the file only if the row was deleted.
 *
 * @returns how many uploads were removed
 */
export async function sweepStaleUploads(now: Date = new Date()): Promise<number> {
  const stale = await prisma.attachment.findMany({
    where: { messageId: null, directMessageId: null, e2eeSentAt: null, createdAt: { lt: new Date(now.getTime() - PENDING_TTL_MS) } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: SWEEP_BATCH,
  });

  let removed = 0;
  for (const { id } of stale) {
    const { count } = await prisma.attachment.deleteMany({ where: { id, messageId: null, directMessageId: null, e2eeSentAt: null } });
    if (count === 1) {
      await removeStoredFiles([id]);
      removed++;
    }
  }
  return removed;
}

/** A message asked for files that are not all the sender's own, waiting, in the place the message is written in. */
export class AttachmentClaimError extends Error {
  constructor() {
    super("Attachment not found");
    this.name = "AttachmentClaimError";
  }
}

/**
 * Put waiting uploads on a message that has just been created, inside the transaction that creates it. Each file has to
 * be the sender's own, uploaded for this very channel or conversation, and on no message yet; the update says so in its
 * condition and the count says whether every one of them matched, so two messages that ask for the same file cannot both
 * get it. When one does not match, the error rolls the message back with it. A file for a channel is claimed only by
 * someone who still reads the channel (asked inside the transaction), so a file uploaded before a person was taken off
 * a private channel cannot be sent into it afterwards.
 *
 * @returns the files now on the message, in the order they were uploaded
 */
export async function claimUploads(
  tx: Prisma.TransactionClient,
  input: {
    ids: readonly string[];
    uploaderId: string;
    place: { channelId: string; messageId: string } | { conversationId: string; directMessageId: string };
  },
) {
  const { ids, uploaderId, place } = input;
  if ("channelId" in place && !(await canReadChannel(uploaderId, place.channelId, tx))) throw new AttachmentClaimError();
  const claimed = await tx.attachment.updateMany({
    where:
      "channelId" in place
        ? { id: { in: [...ids] }, uploaderId, channelId: place.channelId, messageId: null }
        : { id: { in: [...ids] }, uploaderId, conversationId: place.conversationId, directMessageId: null },
    data: "channelId" in place ? { messageId: place.messageId } : { directMessageId: place.directMessageId },
  });
  if (claimed.count !== ids.length) throw new AttachmentClaimError();

  return tx.attachment.findMany({
    where: "channelId" in place ? { messageId: place.messageId } : { directMessageId: place.directMessageId },
    select: ATTACHMENT_SELECT,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}
