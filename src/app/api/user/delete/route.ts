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
 * The Clerk-side delete fires first so a transient Clerk failure doesn't
 * leave the user in a state where their DB record is gone but Clerk still
 * lets them sign in. If Clerk delete fails (logged, 502), DB delete is skipped and the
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
    const blocked = await ownerRefusal(user.id);
    if (blocked) return blocked;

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

    // 2. Delete the local data
    await removeUserData(user);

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
