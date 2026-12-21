import { NextRequest } from "next/server";
import { getChatPageUser } from "@/lib/auth";
import { withStorableParams } from "@/lib/path-params";
import { messageIdFromParam, MESSAGE_PARAM } from "@/lib/message-link";
import { loadServerPage } from "@/lib/chat-page-data/server";
import { answerScreen, langOf, unauthorized } from "@/lib/chat-page-data/route";

/**
 * GET /api/chat/servers/[id]/channels/[channelId][?m=<message id>][&lang=en]
 * A channel's address: what the server's page is made of with that channel open, at the message `m` names when it has the shape of
 * an id. A channel the person does not read is `kind: "notFound"`, as a missing page. The kinds are the server's route's.
 */
export const GET = withStorableParams(async function GET(request: NextRequest, context: { params: Promise<{ id: string; channelId: string }> }) {
  const { id: serverId, channelId } = await context.params;
  const { user, refusal } = await getChatPageUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const linkedMessageId = messageIdFromParam(request.nextUrl.searchParams.getAll(MESSAGE_PARAM));
  return answerScreen(user, request.headers, () => loadServerPage(user, { lang: langOf(request), serverId, channelId, linkedMessageId }));
});
