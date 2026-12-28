import { NextRequest, NextResponse } from "next/server";
import { getVerifiedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { shownName } from "@/lib/sealed-names";
import { deleteClerkUser } from "@konrad-dahl/clerk-kit/next";
import { endStreams } from "@/lib/realtime/stream-guard";
import { publish } from "@/lib/realtime/bus";
import { attachmentIdsWhere } from "@/lib/attachments-db";
import { removeStoredFiles } from "@/lib/uploads";
import { guardMutation } from "@/lib/same-origin";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { announceRemovals, deleteUnreachableGroups } from "@/lib/e2ee-server/removal";
import { hangUp, voiceConnectionsOfAccount } from "@/lib/voice-db";

/**
 * DELETE /api/user/delete
 * GDPR Compliance: Delete user account and all associated data.
 *
 * Bidirectional deletion (Direction 1):
 *  1. Delete the Clerk identity (a failure is logged and answered with 502, and the database row stays)
 *  2. Delete the local DB row — cascades to memberships (and with them the read markers), owned servers, messages and
 *     the mentions of the person. Their direct messages stay in the other person's conversation with no author (they
 *     read "Deleted user"), the person's side of each conversation is set to null, and a conversation whose two sides
 *     are both null is deleted with its messages, in the same transaction. So is every encrypted group nobody can reach any
 *     more (the person's own devices' group, the group of a conversation that just went), with its commits and messages;
 *     the groups of a server or a channel they owned go with the server.
 *     The bans and time-outs the person is under go with the cascade, and so do those of a server they owned. The audit
 *     entries they appear in stay in the server's log with the person set to null (it reads "Deleted user"); an entry
 *     holds links to accounts and no names, and no message text.
 *  3. Close the person's open streams, all of them, in the same request (the stream guard asks Clerk too, but need not wait).
 *  4. Remove the files. The rows of every file the person uploaded, wherever it ended up (the message it was on stays,
 *     without it), and of every file in a server they owned, go with the cascade; the files on disk are removed once the
 *     delete has committed, from the ids read before it. The profile picture of the person and the icon of every server
 *     they owned are removed with them.
 *
 * An owner of a server that has other members is not deleted: the server and every one of their messages would go with
 * the account. The answer is 409 `owner_has_members` with the servers (id, name, how many other members), and it
 * stands until each is handed over (POST /api/servers/[id]/transfer) or deleted. A server with only its owner in it
 * is deleted with the account, as it always was. The check runs before anything is deleted, Clerk's identity included.
 *
 * The Clerk-side delete fires first so a transient Clerk failure doesn't
 * leave the user in a state where their DB record is gone but Clerk still
 * lets them sign in. If Clerk delete fails, DB delete is skipped and the
 * caller can retry. (Direction 2: Clerk → DB via webhook on `user.deleted`,
 * not yet implemented.)
 *
 * Open to a person who has not accepted the current terms: it reads the user with getVerifiedUser. It needs a proof of the
 * second factor younger than ten minutes (403 `reverification_required`, which the client answers with its prompt and a
 * retry) and refuses a session whose token carries an `act` claim (403 `impersonation_refused`).
 */
export const DELETE = guardMutation(async function DELETE(request: NextRequest) {
  const { user, refusal } = await getVerifiedUser(request.headers);
  if (refusal) return refusal;

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const stale = await requireFreshProof(user, request.headers);
  if (stale) return stale;

  try {
    // 0. A server with other people in it has to be handed over or deleted first
    const blocking = await prisma.server.findMany({
      where: { ownerId: user.id, members: { some: { userId: { not: user.id } } } },
      select: { id: true, name: true, nameSealed: true, _count: { select: { members: { where: { userId: { not: user.id } } } } } },
      orderBy: { createdAt: "asc" },
    });
    if (blocking.length > 0) {
      return NextResponse.json(
        {
          error: "owner_has_members",
          message: "Hand over or delete the servers you own that have other members first",
          servers: blocking.map((server) => ({ id: server.id, name: shownName(server), otherMembers: server._count.members })),
        },
        { status: 409 },
      );
    }

    // 1. Delete Clerk identity first
    // user.clerkId is the Clerk user id; demo users carry a mock- id and have no Clerk identity
    if (user.clerkId && user.clerkId.startsWith("user_")) {
      try {
        await deleteClerkUser(user.clerkId, { secretKey: process.env.CLERK_SECRET_KEY });
      } catch (clerkErr) {
        console.error("Clerk delete failed:", clerkErr);
        return NextResponse.json(
          { error: "Failed to delete authentication identity" },
          { status: 502 }
        );
      }
    }

    // 2. Delete local user (cascade deletes all related data via Prisma schema).
    // The memberships that go with the account are read first, to tell the open clients of those servers afterwards:
    // in a server the person only belonged to, their messages lose the author (the database sets Message.authorUserId to null); in one they owned, every member goes.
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
      prisma.user.delete({ where: { id: user.id } }),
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
    if (e2eeGroupIds.length > 0) await announceRemovals({ groupIds: e2eeGroupIds });

    return NextResponse.json({
      success: true,
      message: "Account deleted successfully",
    });
  } catch (error) {
    console.error("Account deletion error:", error);
    return NextResponse.json(
      { error: "Failed to delete account" },
      { status: 500 }
    );
  }
});
