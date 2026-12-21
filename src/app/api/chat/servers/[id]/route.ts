import { NextRequest } from "next/server";
import { getChatPageUser } from "@/lib/auth";
import { withStorableParams } from "@/lib/path-params";
import { loadServerPage } from "@/lib/chat-page-data/server";
import { answerScreen, langOf, unauthorized } from "@/lib/chat-page-data/route";

/**
 * GET /api/chat/servers/[id][?lang=en]
 * A server's own address: what its page is made of, or `kind: "redirect"` with the address of its first channel. The other
 * kinds are "notFound", "noAccess", "banned", "factorNeeded" and "termsNeeded"; a visitor with no session gets 401.
 */
export const GET = withStorableParams(async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id: serverId } = await context.params;
  const { user, refusal } = await getChatPageUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  return answerScreen(user, request.headers, () => loadServerPage(user, { lang: langOf(request), serverId }));
});
