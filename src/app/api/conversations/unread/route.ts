import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { unreadTotal } from "@/lib/direct";

/**
 * GET /api/conversations/unread
 * The total of direct messages the caller has not read, for the header. The live stream (GET /api/me/stream) keeps it
 * current; this is what a connection starts from.
 */
export async function GET() {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    return NextResponse.json({ total: await unreadTotal(user.id) });
  } catch (error) {
    console.error("GET /api/conversations/unread error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
