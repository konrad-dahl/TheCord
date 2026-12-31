import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { withStorableParams } from "@/lib/path-params";
import { markHandled } from "@/lib/reports";
import { isSiteOwner } from "@/lib/site-owner";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * PATCH /api/reports/[id]
 * Mark a report handled. Only the people who read it may: the owner and the moderators of its server, or for a report with
 * no server, or about the owner of its server, the site's owner, and never the reported person. Anyone else gets 404, the answer for a report that does not
 * exist. Marking it again changes nothing (the first time and person stay).
 */
export const PATCH = guardMutation(withStorableParams(async function PATCH(_req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await context.params;
    const handled = await markHandled(id, user.id, isSiteOwner(user));
    if (!handled) return NextResponse.json({ error: "Report not found" }, { status: 404 });
    return NextResponse.json({ report: handled });
  } catch (error) {
    console.error("PATCH /api/reports/[id] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
