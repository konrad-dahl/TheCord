import { NextRequest, NextResponse } from "next/server";
import { getAcceptedUser } from "@/lib/auth";
import { previewInvite } from "@/lib/invites";
import { PREVIEW_RATE, rateRefusal } from "@/lib/limits";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { inviteTokenSchema } from "@/lib/validations/invite";

/**
 * POST /api/invites/preview  (body: `{ token }`)
 * What an invite leads to, for the card the invite page shows before the person presses join: `{ state }` and, with it, the
 * server's name and member count (`ok`), the reason of a ban (`banned`), or the server to open (`member`). Nothing is written and no use is
 * counted: a preview is not a join. The token is the secret from the fragment of the link, so it is sent in a body and
 * never in a path or a query. A token that does not work, for whatever reason (unknown, expired, replaced, used up), is
 * `{ state: "invalid" }`: the answer says nothing about which. PREVIEW_RATE looks at a person's guesses.
 */
export const POST = guardMutation(async function POST(request: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });

    const tooMany = rateRefusal("invite-preview", user.id, PREVIEW_RATE);
    if (tooMany) return tooMany;

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const parsed = inviteTokenSchema.safeParse(read.data);
    // A token of the wrong shape is no invite: the same answer as any other that does not work
    if (!parsed.success) return NextResponse.json({ state: "invalid" });

    return NextResponse.json(await previewInvite(user.id, parsed.data.token));
  } catch (error) {
    console.error("POST /api/invites/preview error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
