import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { deleteClerkUser } from "@konrad-dahl/clerk-kit/next";
import { publish } from "@/lib/realtime/bus";
import { attachmentIdsWhere } from "@/lib/attachments-db";
import { removeStoredFiles } from "@/lib/uploads";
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
 *     are both null is deleted with its messages, in the same transaction.
 *     The bans and time-outs the person is under go with the cascade, and so do those of a server they owned. The audit
 *     entries they appear in stay in the server's log with the person set to null (it reads "Deleted user"); an entry
 *     holds links to accounts and no names, and no message text.
 *  3. Remove the files. The rows of every file the person uploaded, wherever it ended up (the message it was on stays,
 *     without it), and of every file in a server they owned, go with the cascade; the files on disk are removed once the
 *     delete has committed, from the ids read before it. The profile picture of the person and the icon of every server
 *     they owned are removed with them.
 *
 * The Clerk-side delete fires first so a transient Clerk failure doesn't
 * leave the user in a state where their DB record is gone but Clerk still
 * lets them sign in. If Clerk delete fails, DB delete is skipped and the
 * caller can retry. (Direction 2: Clerk → DB via webhook on `user.deleted`,
 * not yet implemented.)
 *
 * Open to a person who has not accepted the current terms: it reads the user with getAuthenticatedUser.
 */
export async function DELETE(request: NextRequest) {
  const user = await getAuthenticatedUser(request.headers);

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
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
    // in a server the person only belonged to, their messages lose the author; in one they owned, every member goes.
    const memberships = await prisma.member.findMany({
      where: { OR: [{ userId: user.id }, { server: { ownerId: user.id } }] },
      select: { id: true, userId: true, serverId: true },
    });
    // The files are found before the rows that point at them are gone
    const fileIds = await attachmentIdsWhere({ OR: [{ uploaderId: user.id }, { channel: { server: { ownerId: user.id } } }] });
    // The profile picture of the person and the icons of the servers they owned are files too, and go the same way
    const ownedServers = await prisma.server.findMany({ where: { ownerId: user.id, iconId: { not: null } }, select: { iconId: true } });
    const pictureIds = [user.avatarId, ...ownedServers.map((server) => server.iconId)].filter((id): id is string => Boolean(id));
    // Whoever is in a voice room that goes with the account (their own place, and every room of a server they owned) is
    // still connected to the media server when the rows go: they are read now and disconnected after
    const voiceRows = await voiceConnectionsOfAccount(user.id);
    await prisma.$transaction([
      prisma.user.delete({ where: { id: user.id } }),
      // The database has set this person's side of each conversation to null; one with both sides gone has no reader left
      prisma.conversation.deleteMany({ where: { userOneId: null, userTwoId: null } }),
    ]);
    await removeStoredFiles([...fileIds, ...pictureIds]);
    for (const row of voiceRows) await hangUp(row.channelId, row.userId);
    for (const member of memberships) {
      publish(member.serverId, { type: "member.removed", userId: member.userId, memberId: member.id });
    }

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
}
