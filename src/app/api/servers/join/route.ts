import { NextRequest, NextResponse } from "next/server";
import { getAcceptedUser } from "@/lib/auth";
import { redeemInvite } from "@/lib/invites";
import { JOIN_RATE } from "@/lib/limits";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { storedRateRefusal } from "@/lib/stored-limits";
import { inviteTokenSchema } from "@/lib/validations/invite";

/**
 * POST /api/servers/join  (body: `{ token }`)
 * Redeems an invite for the signed-in person. It runs only when the person presses the button on the invite card, never when
 * the invite page is loaded, so a link preview or a prefetch that carries a session joins nobody. The secret is in the body:
 * the invite link keeps it in its fragment, which a browser never sends, so no access log holds it.
 * The answer is `{ outcome }`: `joined` (a guest now) with `serverId`, `member` (already one) with `serverId`, `pending` (the
 * server asks for approval and the person waits in its list of join requests; also what a refused person reads) with
 * `serverName`, `banned` with the server's name and the reason, and `invalid` for a token that does not work for any reason
 * (unknown, expired, replaced, used up). A use of the invite is counted when the person lands in the server or in the list.
 * A person may press the button JOIN_RATE times in a window (lib/limits.ts, counted in the database, a wrong token
 * included); the next answers 429 with `Retry-After`.
 */
export const POST = guardMutation(async function POST(request: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });

    const tooMany = await storedRateRefusal("join", user.id, JOIN_RATE);
    if (tooMany) return tooMany;

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const parsed = inviteTokenSchema.safeParse(read.data);
    if (!parsed.success) return NextResponse.json({ outcome: "invalid" });

    return NextResponse.json(await redeemInvite(user.id, parsed.data.token));
  } catch (error) {
    console.error("POST /api/servers/join error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
