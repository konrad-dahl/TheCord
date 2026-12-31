import { NextResponse } from "next/server";
import { getSessionState, redirectToSignIn } from "@/lib/auth";
import { chatSplit, enterUrl, safeChatTarget, secondFactorUrl, startUrl } from "@/lib/chat-origin";
import { isNonceHash, mintTicket } from "@/lib/chat-session";
import { MissingKeyError } from "@/lib/second-factor/crypto";
import { secondFactorGate } from "@/lib/second-factor/gate";
import { readSession } from "@/lib/second-factor/session";
import { langOf, pathTo } from "@/site/routes";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

/**
 * The way from the chat origin to a session, on the main origin where Clerk runs (docs/decisions/chat-origin.md). The chat origin
 * (/chat-start) sends a visitor who has no session there, with the page they wanted in `to` and the hash of a nonce it set in
 * their browser in `n`. A person who is signed in here gets a ticket: one minute, one use, tied to that nonce and to the Clerk
 * session they are signed in with, handed to /chat-session on the chat origin, which exchanges it for the chat origin's own cookie.
 * Nothing of Clerk's goes across and no cookie of Clerk's is read there. Anyone else is sent to Clerk's sign-in, which returns
 * here. TheCord's own second factor is checked first, with the gate every other route uses: a person who has none, or whose
 * session has not shown it, is sent to the second-factor screen of the main origin and back to this address, and a person
 * whose session holds a proof gets a ticket that carries when the factor was last shown, so the chat origin can give the same
 * proof. `to` is a path of a chat page and never an address, so this is no open redirect. With the split off the route does not exist.
 */
export async function GET(request: Request) {
  const split = chatSplit();
  if (!split) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const params = new URL(request.url).searchParams;
  const to = safeChatTarget(params.get("to"));
  const nonceHash = params.get("n");
  // A link with no browser nonce (an old one) starts from the chat origin, which makes one
  if (!isNonceHash(nonceHash)) return NextResponse.redirect(startUrl(split, to), 303);
  const { user, suspended } = await getSessionState(request.headers);
  // No ticket for somebody whose account is suspended: the start page says why, in the language of the page they wanted
  if (suspended) return NextResponse.redirect(`${split.main}${pathTo(langOf(to), "home")}`, { status: 303, headers: NO_STORE });
  if (!user) {
    // Back here after the sign-in, on the main origin: the address Clerk returns to is this route, and the route sends the person on
    return redirectToSignIn(enterUrl(split, to, nonceHash));
  }
  try {
    const gate = await secondFactorGate(user, request.headers);
    // The demo login of a development process has no gate to speak of and so no session in the answer
    const session = gate.session ?? (await readSession(request.headers, {}));
    // Somebody signed in as this person through Clerk's impersonation is not handed a way into the chat; and a session
    // that carries no id has nothing to check later
    if (session.impersonated) return NextResponse.json({ error: "impersonation_refused" }, { status: 403, headers: NO_STORE });
    if (!session.sessionId) return NextResponse.json({ error: "no_session" }, { status: 401, headers: NO_STORE });
    // No second factor yet, or this session has not shown it: the screen that every page of the main origin shows for that,
    // which comes back to this address when the person has shown a factor
    if (gate.step !== "ok") return NextResponse.redirect(secondFactorUrl(split, to, nonceHash), { status: 303, headers: NO_STORE });
    const ticket = mintTicket({
      clerkId: user.clerkId,
      userId: user.id,
      sessionId: session.sessionId,
      verifiedAt: gate.proof?.verifiedAt ?? Date.now(),
      nonceHash,
      to,
    });
    return NextResponse.redirect(`${split.chat}/chat-session?ticket=${encodeURIComponent(ticket)}`, { status: 303, headers: NO_STORE });
  } catch (error) {
    if (error instanceof MissingKeyError) return NextResponse.json({ error: "chat_session_unavailable" }, { status: 503, headers: NO_STORE });
    throw error;
  }
}

