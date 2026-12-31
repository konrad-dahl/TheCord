import { NextRequest, NextResponse } from "next/server";
import { getVerifiedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { deleteClerkUser } from "@konrad-dahl/clerk-kit/next";
import { guardMutation } from "@/lib/same-origin";
import { ownerRefusal, removeUserData } from "@/lib/account-delete";

/**
 * DELETE /api/user/delete
 * GDPR Compliance: Delete the shared sign-in and all of the person's data here.
 *
 * The sign-in is one Clerk user that TheCord shares with Volonto, Dial-In and Drone Delights, so this ends it for all of
 * them. DELETE /api/user/data removes the same rows and keeps it. What goes is in src/lib/account-delete.ts, and so is
 * the refusal (409 `owner_has_members`) for an owner of a server with other members, which is checked before anything
 * is deleted, Clerk's identity included.
 *
 * TheCord's data goes first and the Clerk user last, so no failure leaves data here that no sign-in reaches. If the database
 * delete fails, Clerk is not asked and nothing has changed (500): the person can try again. If Clerk fails after it (logged,
 * 502 `sign_in_not_deleted`), the data is gone and only the sign-in is left: the person signs in again and deletes it once
 * more. (Direction 2: Clerk → DB via webhook on `user.deleted`, not yet implemented.)
 *
 * Open to a person who has not accepted the current terms, and to one who is suspended or whom the closed beta turned away (`ownData`): it reads
 * the user with getVerifiedUser. It needs a proof of the
 * second factor younger than ten minutes (403 `reverification_required`, which the client answers with its prompt and a
 * retry) and refuses a session whose token carries an `act` claim (403 `impersonation_refused`).
 */
export const DELETE = guardMutation(async function DELETE(request: NextRequest) {
  const { user, refusal } = await getVerifiedUser(request.headers, { ownData: true });
  if (refusal) return refusal;

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const stale = await requireFreshProof(user, request.headers);
  if (stale) return stale;

  try {
    // 0. A server with other people in it has to be handed over or deleted first
    const blocked = await ownerRefusal(user.id);
    if (blocked) return blocked;

    // 1. Delete the local data
    await removeUserData(user);

    // 2. Delete the Clerk identity
    // user.clerkId is the Clerk user id; demo users carry a mock- id and have no Clerk identity
    if (user.clerkId && user.clerkId.startsWith("user_")) {
      try {
        await deleteClerkUser(user.clerkId, { secretKey: process.env.CLERK_SECRET_KEY });
      } catch (clerkErr) {
        console.error("Data deleted, but the Clerk delete failed:", clerkErr);
        return NextResponse.json({ error: "sign_in_not_deleted" }, { status: 502 });
      }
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
});
