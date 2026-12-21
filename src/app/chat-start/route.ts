import { NextResponse } from "next/server";
import { chatSplit, enterUrl, onChatOrigin, safeChatTarget } from "@/lib/chat-origin";
import { ENTER_TTL_MS, newEnterNonce } from "@/lib/chat-session";

export const dynamic = "force-dynamic";

/**
 * The start of the way in, on the chat origin (docs/decisions/chat-origin.md). The browser is given a random nonce in a
 * cookie of this origin and sent to the main origin with the nonce's hash. The ticket the main origin makes carries that
 * hash, and /chat-session accepts it only from the browser that holds the nonce, so a ticket made for somebody else's
 * browser, and handed to this one in a link, is refused. Only on the chat origin.
 */
export async function GET(request: Request) {
  const split = chatSplit();
  if (!split || !onChatOrigin(request.headers)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const to = safeChatTarget(new URL(request.url).searchParams.get("to"));
  const { nonce, hash } = newEnterNonce();
  const response = NextResponse.redirect(enterUrl(split, to, hash), { status: 303, headers: { "Cache-Control": "no-store" } });
  response.cookies.set("thecord_enter", nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ENTER_TTL_MS / 1000,
  });
  return response;
}
