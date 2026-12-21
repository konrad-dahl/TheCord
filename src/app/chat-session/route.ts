import { NextResponse } from "next/server";
import { chatSplit, onChatOrigin, safeChatTarget } from "@/lib/chat-origin";
import { CHAT_SESSION_MS, cookieFrom, hashNonce, redeemTicket, sessionLive, signChatSession } from "@/lib/chat-session";
import { MissingKeyError, safeEqual } from "@/lib/second-factor/crypto";

export const dynamic = "force-dynamic";

// The page of a ticket is never kept and never names itself to the next page: the ticket is in its address
const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status, headers: HEADERS });

/**
 * The end of the way in, on the chat origin (docs/decisions/chat-origin.md): the ticket the main origin made is exchanged for
 * the chat origin's own session cookie. The ticket must be genuine, unused and not run out, must belong to the browser that
 * holds the nonce /chat-start gave it, and the Clerk session it names must be active, which Clerk's Backend API says. The
 * answer is a redirect to the page the person wanted, so the ticket is not left in the address bar. It never redirects back to
 * the main origin: a refusal is a refusal, so no failure here can make a loop.
 */
export async function GET(request: Request) {
  const split = chatSplit();
  if (!split || !onChatOrigin(request.headers)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const value = new URL(request.url).searchParams.get("ticket");
  if (!value) return refuse("ticket_missing", 400);
  try {
    const ticket = redeemTicket(value);
    if (!ticket) return refuse("ticket_invalid", 403);
    const nonce = cookieFrom(request.headers, "thecord_enter");
    if (!nonce || !safeEqual(hashNonce(nonce), ticket.nonceHash)) return refuse("ticket_not_for_this_browser", 403);
    const live = await sessionLive(ticket.sessionId);
    if (live === "ended") return refuse("session_ended", 403);
    if (live === "unavailable") return refuse("session_unchecked", 503);
    const response = NextResponse.redirect(`${split.chat}${safeChatTarget(ticket.to)}`, { status: 303, headers: HEADERS });
    response.cookies.set("thecord_chat", signChatSession({ clerkId: ticket.clerkId, sessionId: ticket.sessionId }), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: CHAT_SESSION_MS / 1000,
    });
    response.cookies.set("thecord_enter", "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
    return response;
  } catch (error) {
    if (error instanceof MissingKeyError) return refuse("chat_session_unavailable", 503);
    throw error;
  }
}
