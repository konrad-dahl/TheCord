import { prisma } from "@/lib/prisma";
import { COMMIT_PAGE_BYTES, COMMIT_PAGE_MAX } from "./limits";

/** How many rows are read at a time, so a page is not paid for with many commits that do not fit in it. */
const BATCH = 8;

/**
 * The commits of a group from epoch `from` on, oldest first: at most `limit` of them and at most `COMMIT_PAGE_BYTES` of commit,
 * but always one when there is one. `hasMore` says the group holds more after these.
 */
export async function commitPage(groupId: string, from: bigint, limit = COMMIT_PAGE_MAX) {
  const rows: Awaited<ReturnType<typeof prisma.e2eeCommit.findMany>> = [];
  let bytes = 0;
  for (let next = from; ; ) {
    const batch = await prisma.e2eeCommit.findMany({ where: { groupId, epoch: { gte: next } }, orderBy: { epoch: "asc" }, take: BATCH });
    for (const row of batch) {
      bytes += row.commit.length;
      if (rows.length === limit || (rows.length > 0 && bytes > COMMIT_PAGE_BYTES)) return { rows, hasMore: true };
      rows.push(row);
      next = row.epoch + BigInt(1);
    }
    if (batch.length < BATCH) return { rows, hasMore: false };
  }
}
