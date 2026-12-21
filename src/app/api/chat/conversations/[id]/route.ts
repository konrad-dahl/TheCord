import { NextRequest } from "next/server";
import { getChatPageUser } from "@/lib/auth";
import { withStorableParams } from "@/lib/path-params";
import { loadMessagesPage } from "@/lib/chat-page-data/messages";
import { answerScreen, unauthorized } from "@/lib/chat-page-data/route";

/**
 * GET /api/chat/conversations/[id]
 * The messages screen with one conversation open. An id that is not the person's own is `kind: "notFound"`, the same answer as
 * an id that does not exist. The other kinds are the list's route's.
 */
export const GET = withStorableParams(async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const { user, refusal } = await getChatPageUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  return answerScreen(user, request.headers, () => loadMessagesPage(user, id));
});
