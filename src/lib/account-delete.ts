import { NextResponse } from "next/server";
import type { Account } from "./address";
import { prisma } from "@/lib/prisma";
import { shownName } from "@/lib/sealed-names";
import { endStreams } from "@/lib/realtime/stream-guard";
import { publish } from "@/lib/realtime/bus";
import { attachmentIdsWhere } from "@/lib/attachments-db";
import { removeStoredFiles } from "@/lib/uploads";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { announceRemovals, deleteUnreachableGroups } from "@/lib/e2ee-server/removal";
import { hangUp, voiceConnectionsOfAccount } from "@/lib/voice-db";
import type { Suspension } from "@/lib/suspension";
import { keepSuspension } from "@/lib/suspension-after-deletion";

/**
 * What a person's deletion removes from TheCord, the same whether the shared sign-in stays (DELETE /api/user/data) or
 * goes too (DELETE /api/user/delete).
 *
 * The row in User goes, and with it by cascade: the memberships (and with them the read markers and the notification
 * settings), the servers the person owned, their second factor, their security log, their devices and keys. The ciphertext of
 * what they wrote names no sender and stays in the groups of the others. The person's side of each conversation is set to null,
 * and a conversation whose two sides are both null is deleted with its group, in the same transaction. So is every
 * encrypted group nobody can reach any more (the person's own devices' group, the group of a conversation that just went),
 * with its commits and messages; the groups of a server or a channel they owned go with the server. A newsletter sign-up
 * under the account's address goes in the same transaction. The bans and time-outs
 * the person is under go with the cascade, and so do those of a server they owned. The audit entries they appear in stay in
 * the server's log with the person set to null (it reads "Deleted user"); an entry holds links to accounts and no names,
 * and no message text.
 *
 * An account that is suspended leaves its suspension behind, in the same transaction: a keyed hash of the Clerk user id, the dates
 * and the reason, until it ends (src/lib/suspension-after-deletion.ts). The history of suspensions (SuspensionEntry) stays with
 * the person set to null.
 *
 * The person's open streams are closed in the same request (the stream guard asks Clerk too, but need not wait).
 *
 * The rows of every file the person uploaded, wherever it ended up (the message it was on stays, without it), and of every
 * file in a server they owned, go with the cascade; the files on disk are removed once the delete has committed, from the
 * ids read before it. The profile picture of the person and the icon of every server they owned are removed with them.
 */

/**
 * An owner of a server that has other members is not deleted: the server and every one of their messages would go with
 * the account. The answer is 409 `owner_has_members` with the servers (id, name, how many other members), and it stands
 * until each is handed over (POST /api/servers/[id]/transfer) or deleted. A server with only its owner in it is deleted
 * with the account. Null when nothing stands in the way. The routes ask before anything is deleted.
 */
export async function ownerRefusal(userId: string): Promise<NextResponse | null> {
  const blocking = await prisma.server.findMany({
    where: { ownerId: userId, members: { some: { userId: { not: userId } } } },
    select: { id: true, name: true, nameSealed: true, _count: { select: { members: { where: { userId: { not: userId } } } } } },
    orderBy: { createdAt: "asc" },
  });
  if (blocking.length === 0) return null;
  return NextResponse.json(
    {
      error: "owner_has_members",
      message: "Hand over or delete the servers you own that have other members first",
      servers: blocking.map((server) => ({ id: server.id, name: shownName(server), otherMembers: server._count.members })),
    },
    { status: 409 },
  );
}

/** Deletes the person's row and everything that goes with it, and tells whoever has to know. */
export async function removeUserData(user: Suspension & Pick<Account, "clerkId" | "avatarId" | "email">): Promise<void> {
  // The memberships that go with the account are read first, to tell the open clients of those servers afterwards:
  // in a server the person only belonged to, the lists that are open take their name off what they wrote; in one they owned, every member goes.
  const memberships = await prisma.member.findMany({
    where: { OR: [{ userId: user.id }, { server: { ownerId: user.id } }] },
    select: { id: true, userId: true, serverId: true },
  });
  // The files are found before the rows that point at them are gone
  const fileIds = await attachmentIdsWhere({ OR: [{ uploaderId: user.id }, { channel: { server: { ownerId: user.id } } }] });
  // The profile picture of the person and the icons of the servers they owned are files too, and go the same way
  const ownedServers = await prisma.server.findMany({ where: { ownerId: user.id, iconId: { not: null } }, select: { iconId: true } });
  const pictureIds = [user.avatarId, ...ownedServers.map((server) => server.iconId)].filter((id): id is string => Boolean(id));
  // The groups the person's devices were in: the rows that name them go with the account, and the devices that may commit are
  // told afterwards to take the leaves out of the trees
  const e2eeGroupIds = e2eeEnabled() ? [...new Set((await prisma.e2eeGroupMember.findMany({ where: { userId: user.id }, select: { groupId: true } })).map((row) => row.groupId))] : [];
  // Whoever is in a voice room that goes with the account (their own place, and every room of a server they owned) is
  // still connected to the media server when the rows go: they are read now and disconnected after
  const voiceRows = await voiceConnectionsOfAccount(user.id);
  await prisma.$transaction([
    // Only the row that was read: a suspension written since makes this fail, and the next try carries it
    prisma.user.delete({ where: { id: user.id, suspendedAt: user.suspendedAt, suspendedUntil: user.suspendedUntil, suspensionReason: user.suspensionReason } }),
    ...keepSuspension(user),
    // The newsletter sign-up belongs to no account; the address is all that ties it to the person, stored in lower case
    prisma.waitlistSignup.deleteMany({ where: { email: user.email.toLowerCase() } }),
    // The database has set this person's side of each conversation to null; one with both sides gone has no reader left
    prisma.conversation.deleteMany({ where: { userOneId: null, userTwoId: null } }),
    // Their devices are gone with the account, and a conversation that went took its binding along: what is left unnamed goes
    deleteUnreachableGroups(prisma),
  ]);
  await removeStoredFiles([...fileIds, ...pictureIds]);
  for (const row of voiceRows) await hangUp(row.channelId, row.userId);
  for (const member of memberships) {
    publish(member.serverId, {
      type: "member.removed",
      userId: member.userId,
      memberId: member.id,
      // Only this account is gone: the other members of a server it owned go with the server, and their messages go too
      accountDeleted: member.userId === user.id,
    });
    // The servers' streams of everyone who went with a server, and every stream of the deleted person's, close in this request
    if (member.userId !== user.id) endStreams(member.userId, { serverId: member.serverId });
  }
  endStreams(user.id);
  // The rows are gone by now: a failure to tell the admins must not stop what the caller still has to do (the sign-in)
  if (e2eeGroupIds.length > 0) {
    await announceRemovals({ groupIds: e2eeGroupIds }).catch((error) => console.error("Failed to announce the removals of a deleted account:", error));
  }
}
