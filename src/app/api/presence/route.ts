import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/read-body";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { presence } from "@/lib/realtime/presence";
import { tabVisibilitySchema } from "@/lib/validations/presence";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/presence { tab, visible }
 * The browser says that one of the caller's tabs came to the front or went to the back, as the visibilitychange event
 * fires. The tab is the one named in the stream's address. Presence turns idle five minutes after the last visible tab
 * is hidden; a visible tab turns it online at once. Only the caller's own connections are touched.
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const body = read.data;
    const validation = tabVisibilitySchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }

    presence.setTabVisible(user.id, validation.data.tab, validation.data.visible);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error("POST /api/presence error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
