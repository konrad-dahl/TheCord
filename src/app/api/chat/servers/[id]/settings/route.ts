import { NextRequest } from "next/server";
import { getChatPageUser } from "@/lib/auth";
import { withStorableParams } from "@/lib/path-params";
import { loadServerSettingsPage } from "@/lib/chat-page-data/settings";
import { answerScreen, unauthorized } from "@/lib/chat-page-data/route";

/**
 * GET /api/chat/servers/[id]/settings[?before=<audit entry id>]
 * A server's settings page: its moderation log (the page `before` asks for, the newest without it), the people waiting to be let in,
 * the ban list and, for the owner, the forms. The kinds are "ok", "noAccess" (only the owner and the moderators read it), "banned",
 * "notFound", "factorNeeded" and "termsNeeded"; a visitor with no session gets 401.
 */
export const GET = withStorableParams(async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id: serverId } = await context.params;
  const { user, refusal } = await getChatPageUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const before = new URL(request.url).searchParams.get("before");
  return answerScreen(user, request.headers, () => loadServerSettingsPage(user, { serverId, before }));
});
