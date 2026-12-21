import { NextRequest } from "next/server";
import { getChatPageUser } from "@/lib/auth";
import { loadMessagesPage } from "@/lib/chat-page-data/messages";
import { answerScreen, unauthorized } from "@/lib/chat-page-data/route";

/**
 * GET /api/chat/conversations
 * The messages screen on the list's own address: the conversations, with none open. `kind` is "ok", or "factorNeeded" or
 * "termsNeeded"; a visitor with no session gets 401.
 */
export async function GET(request: NextRequest) {
  const { user, refusal } = await getChatPageUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  return answerScreen(user, request.headers, () => loadMessagesPage(user));
}
