import type { Prisma } from "@prisma/client";

/**
 * A group is made on the server before the device that asked for it stores it, so a page that closes in between leaves a group
 * that nobody holds the keys of. This is the rule for when the account that made one may finish it or put another in its place.
 */

export interface UnfinishedFacts {
  id: string;
  closedAt: Date | null;
  epoch: bigint;
  nextSeq: bigint;
  firstSeq: bigint;
  unstoredById: string | null;
}

/**
 * Whether this person, on the device `deviceId` that says it does not hold the group, may finish or replace it. All of it must hold:
 * the group is open, nothing was ever committed or sent in it, no device of anyone else is in it, and either the asking device is
 * the one in it (so nobody holds it) or this account made it and no device has said it stored it. A group made before the server
 * noted the account has only the first of these two ways, since another device of the account may hold it.
 */
export async function unfinishedFor(db: Pick<Prisma.TransactionClient, "e2eeGroupMember">, group: UnfinishedFacts, userId: string, deviceId: string): Promise<boolean> {
  if (group.closedAt || group.epoch !== BigInt(0) || group.nextSeq !== group.firstSeq) return false;
  const roster = await db.e2eeGroupMember.findMany({ where: { groupId: group.id }, select: { userId: true, deviceId: true } });
  if (roster.some((row) => row.userId !== userId)) return false;
  return group.unstoredById === userId || roster.some((row) => row.deviceId === deviceId);
}
