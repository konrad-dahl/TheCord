import { NextResponse } from "next/server";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { chatSplit, enterUrl, safeChatTarget } from "@/lib/chat-origin";

export const dynamic = "force-dynamic";

/**
 * The way from the chat origin to a session, on the main origin where Clerk runs (docs/decisions/chat-origin.md). The chat
 * origin sends a visitor who has no session here with the page they wanted in `to`. A person who is signed in goes straight
 * back to that page on the chat origin, and the cookie Clerk keeps for the whole domain goes with them; anyone else is sent
 * to Clerk's sign-in, which returns here and then on. `to` is a path of a chat page and never an address, so this is no
 * open redirect. With the split off the route does not exist.
 */
export async function GET(request: Request) {
  const split = chatSplit();
  if (!split) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const to = safeChatTarget(new URL(request.url).searchParams.get("to"));
  const user = await getAuthenticatedUser(request.headers);
  if (user) return NextResponse.redirect(`${split.chat}${to}`, 303);
  // Back here after the sign-in, on the main origin: the address Clerk returns to is this route, and the route sends the person on
  return redirectToSignIn(enterUrl(split, to));
}
