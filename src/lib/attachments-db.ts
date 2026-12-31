import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PENDING_TTL_MS } from "@/lib/attachments";
import { removeStoredFiles } from "@/lib/uploads";

/**
 * The database side of the files: finding which ones a delete is about to take with it, and removing the ones nobody
 * sent. The rows go by the foreign keys (a channel, a server, a conversation or an account that goes takes its attachments
 * with it); this is what finds the files that belong to those rows.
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
 * Remove the uploads that were never sent: attachments older than PENDING_TTL_MS whose message was never stored. Their rows and
 * their files go. It runs at the start of an upload, which is the one event that makes more of them, so there is no
 * timer: nothing else fills the disk, and a quiet app has nothing to clean. A file whose message is stored at the same
 * moment is left alone: the row is deleted only if it is still waiting, and the file only if the row was deleted. A row that is not
 * marked as ciphertext is never touched: whether it was sent is not known here.
 *
 * @returns how many uploads were removed
 */
export async function sweepStaleUploads(now: Date = new Date()): Promise<number> {
  const stale = await prisma.attachment.findMany({
    where: { e2ee: true, e2eeSentAt: null, createdAt: { lt: new Date(now.getTime() - PENDING_TTL_MS) } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: SWEEP_BATCH,
  });

  let removed = 0;
  for (const { id } of stale) {
    const { count } = await prisma.attachment.deleteMany({ where: { id, e2ee: true, e2eeSentAt: null } });
    if (count === 1) {
      await removeStoredFiles([id]);
      removed++;
    }
  }
  return removed;
}
