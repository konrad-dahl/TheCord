import { NextRequest, NextResponse } from "next/server";
import { getChatPageUser } from "@/lib/auth";
import { MissingKeyError } from "@/lib/second-factor/crypto";
import { secondFactorUnavailable } from "@/lib/second-factor/gate";
import { loadMe } from "@/lib/chat-page-data/me";
import { unauthorized } from "@/lib/chat-page-data/route";

/**
 * GET /api/chat/me
 * What the frame of every chat screen needs: the person, the step of their second factor, whether they have accepted the terms,
 * the direct messages they have not read and which factors they have. It answers a person who has not passed the second factor
 * or the terms too (that is what it tells them); a visitor with no session gets 401.
 */
export async function GET(request: NextRequest) {
  try {
    const { user, refusal } = await getChatPageUser(request.headers);
    if (refusal) return refusal;
    if (!user) return unauthorized();
    return NextResponse.json(await loadMe(user, request.headers));
  } catch (error) {
    if (error instanceof MissingKeyError) return secondFactorUnavailable();
    console.error("GET /api/chat/me error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
