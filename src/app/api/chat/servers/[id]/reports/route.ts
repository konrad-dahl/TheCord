import { NextRequest } from "next/server";
import { getChatPageUser } from "@/lib/auth";
import { withStorableParams } from "@/lib/path-params";
import { loadReportsPage } from "@/lib/chat-page-data/reports";
import { answerScreen, unauthorized } from "@/lib/chat-page-data/route";

/**
 * GET /api/chat/servers/[id]/reports[?show=handled]
 * A server's queue of reports: the open ones, or the handled ones with `show=handled`. The kinds are "ok", "noAccess" (only the
 * owner and the moderators read it, and never a report about themselves), "banned", "notFound", "factorNeeded" and "termsNeeded";
 * a visitor with no session gets 401.
 */
export const GET = withStorableParams(async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id: serverId } = await context.params;
  const { user, refusal } = await getChatPageUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const show = new URL(request.url).searchParams.get("show");
  return answerScreen(user, request.headers, () => loadReportsPage(user, { serverId, show }));
});
