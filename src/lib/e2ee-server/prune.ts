import { prisma } from "@/lib/prisma";
import { CIPHERTEXT_FLOOR_DAYS } from "./limits";
import { qualifying } from "./removal";

/**
 * How long the server keeps what a group holds. A commit or a message is deleted when it is CIPHERTEXT_FLOOR_DAYS old and every
 * device that may still read it has passed it (`E2eeGroupMember.cursorSeq` and `cursorEpoch`, which each device reports after it
 * has stored what it fetched). The devices that count are those in the group whose people still qualify for it (removal.ts): a
 * revoked device has no row, and a person the server has cut off can fetch nothing. A device that has not been opened holds what
 * came after it joined until it is, or until it is removed. A group with no device that counts keeps nothing past the floor.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const lowest = (values: bigint[]): bigint | null => values.reduce<bigint | null>((low, v) => (low === null || v < low ? v : low), null);

/** Deletes what every device has passed and the floor no longer holds. Returns how much went. */
export async function pruneEncrypted(now: Date = new Date()): Promise<{ commits: number; messages: number }> {
  const old = { createdAt: { lt: new Date(now.getTime() - CIPHERTEXT_FLOOR_DAYS * DAY_MS) } };
  const holding = [
    ...(await prisma.e2eeMessage.groupBy({ by: ["groupId"], where: old })),
    ...(await prisma.e2eeCommit.groupBy({ by: ["groupId"], where: old })),
  ];
  const gone = { commits: 0, messages: 0 };
  for (const groupId of new Set(holding.map((row) => row.groupId))) {
    const group = await prisma.e2eeGroup.findUnique({ where: { id: groupId } });
    if (!group) continue;
    const roster = await prisma.e2eeGroupMember.findMany({ where: { groupId }, select: { userId: true, addedEpoch: true, cursorSeq: true, cursorEpoch: true } });
    const fit = await qualifying(prisma, group, roster.map((row) => row.userId));
    const readers = roster.filter((row) => fit.has(row.userId));
    // A device added while this runs starts past all of it, so reading the roster first takes nothing it needs
    const seq = lowest(readers.map((row) => row.cursorSeq));
    const epoch = lowest(readers.map((row) => (row.cursorEpoch > row.addedEpoch ? row.cursorEpoch : row.addedEpoch)));
    gone.messages += (await prisma.e2eeMessage.deleteMany({ where: { groupId, ...old, ...(seq === null ? {} : { seq: { lte: seq } }) } })).count;
    gone.commits += (await prisma.e2eeCommit.deleteMany({ where: { groupId, ...old, ...(epoch === null ? {} : { epoch: { lt: epoch } }) } })).count;
  }
  return gone;
}

/**
 * Prunes now and once a day after that. What is left to wait for is age, which no event tells of, so a daily job is the right
 * shape. Started once per process by src/instrumentation.ts; does not keep the process alive. It runs whether the encryption's
 * switch is on or not: how long something is kept does not depend on it.
 */
export function startEncryptedPrune(): void {
  const globalState = globalThis as unknown as { thecordEncryptedPrune?: ReturnType<typeof setInterval> };
  if (globalState.thecordEncryptedPrune) return;
  const run = () => pruneEncrypted().catch((error) => console.error("encrypted store prune failed:", error));
  void run();
  globalState.thecordEncryptedPrune = setInterval(run, DAY_MS);
  globalState.thecordEncryptedPrune.unref?.();
}
