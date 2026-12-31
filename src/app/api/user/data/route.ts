import { NextRequest, NextResponse } from "next/server";
import { getVerifiedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { readSession } from "@/lib/second-factor/session";
import { isClerkUserId, revokeClerkSession } from "@/lib/clerk-api";
import { markSessionEnded } from "@/lib/chat-session";
import { guardMutation } from "@/lib/same-origin";
import { ownerRefusal, removeUserData } from "@/lib/account-delete";

/**
 * DELETE /api/user/data
 * Delete all of the person's data on TheCord and sign them out. The sign-in itself stays: it is one Clerk user shared with
 * Volonto, Dial-In and Drone Delights, and this never deletes or changes it. What goes is exactly what DELETE
 * /api/user/delete removes here (src/lib/account-delete.ts), with the same refusal for an owner of a server with other
 * members (409 `owner_has_members`).
 *
 * The session the request came in on is ended at Clerk once the rows are gone. The page signs out on its own too, but the
 * chat origin has no Clerk to do that with. A session Clerk could not end is logged and the deletion stands.
 *
 * The same gates as the other deletion: open before the terms and to a person who is suspended or whom the closed beta turned away, a proof of the second factor younger than ten minutes, and
 * no impersonated session.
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
    const blocked = await ownerRefusal(user.id);
    if (blocked) return blocked;

    // Read before the rows go. The demo users have no Clerk session.
    const sessionId = isClerkUserId(user.clerkId) ? (await readSession(request.headers, {})).sessionId : null;

    await removeUserData(user);

    if (sessionId) {
      if (await revokeClerkSession(sessionId)) markSessionEnded(sessionId);
      else console.error("Data deleted, but the Clerk session could not be ended");
    }

    return NextResponse.json({ success: true, message: "Data deleted successfully" });
  } catch (error) {
    console.error("Data deletion error:", error);
    return NextResponse.json({ error: "Failed to delete data" }, { status: 500 });
  }
});
