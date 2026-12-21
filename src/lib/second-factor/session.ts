import { auth } from "@clerk/nextjs/server";
import { onChatOrigin } from "../chat-origin";
import { chatSessionOf } from "../chat-session";
import { bearerToken, cookieValue, readConfig, remoteKeys, verifySessionToken } from "@konrad-dahl/clerk-kit/node";

/** What the second factor needs to know about the Clerk session behind a request. */
export interface SessionInfo {
  /** Clerk's session id (`sid`), or null when the token carries none; a proof cannot be bound to nothing. */
  sessionId: string | null;
  /** True when the token has an `act` claim: someone is signed in as this person through Clerk's impersonation. */
  impersonated: boolean;
}

let keys: ReturnType<typeof remoteKeys> | undefined;

const hasActor = (value: unknown): boolean => value !== null && value !== undefined && value !== false && value !== "";

/**
 * Reads the Clerk session of a request. Inside the proxy that is Clerk's own `auth()`; on the routes the proxy does not
 * run on (the uploads) it is the session token in the request's headers, verified the way the kit verifies it. The demo
 * login has no Clerk session: its id is made from the demo user, and it cannot be impersonated.
 */
export async function readSession(headers: Headers, options: { outsideProxy?: boolean; demoUserId?: string; demo?: boolean }): Promise<SessionInfo> {
  if (options.demo) return { sessionId: options.demoUserId ? `demo:${options.demoUserId}` : null, impersonated: false };
  // The chat origin has no Clerk: its session is the chat cookie, which names the Clerk session the person signed in with on the
  // main origin. A session an impersonator holds is never handed over (src/app/chat-enter/route.ts), so none is impersonated here.
  if (onChatOrigin(headers)) return { sessionId: (await chatSessionOf(headers))?.sessionId ?? null, impersonated: false };
  if (!options.outsideProxy) {
    const session = await auth();
    return {
      sessionId: typeof session.sessionId === "string" ? session.sessionId : null,
      impersonated: hasActor((session as { actor?: unknown }).actor) || hasActor((session.sessionClaims as { act?: unknown } | null | undefined)?.act),
    };
  }
  const token = bearerToken(headers) ?? cookieValue(headers, "__session");
  if (!token) return { sessionId: null, impersonated: false };
  const config = readConfig();
  const issuer = config.frontendApi;
  if (!issuer) return { sessionId: null, impersonated: false };
  keys ??= remoteKeys(issuer);
  try {
    const verified = await verifySessionToken(token, { issuer, allowedOrigins: config.allowedOrigins, keys });
    return { sessionId: verified.sid, impersonated: hasActor(verified.claims.act) };
  } catch {
    return { sessionId: null, impersonated: false };
  }
}
