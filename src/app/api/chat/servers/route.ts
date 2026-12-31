import { NextRequest } from "next/server";
import { getChatPageUser } from "@/lib/auth";
import { loadServersPage } from "@/lib/chat-page-data/servers";
import { answerScreen, unauthorized } from "@/lib/chat-page-data/route";

/**
 * GET /api/chat/servers
 * The servers screen: the servers the person belongs to, the one joined last first. `kind` is "ok", or
 * "factorNeeded" or "termsNeeded" when the person has not passed that gate; a visitor with no session gets 401.
 */
export async function GET(request: NextRequest) {
  const { user, refusal } = await getChatPageUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  return answerScreen(user, request.headers, () => loadServersPage(user));
}
