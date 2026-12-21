import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";
import { authMode, azpAllowed, readConfig } from "@konrad-dahl/clerk-kit/core";
import { DEMO_SIGNED_OUT } from "./auth-mode";
import { chatSplit, originOfRequest } from "./chat-origin";
import { readChatCookie } from "./chat-session";

/**
 * What the proxy knows of the request's session once Clerk has read it. `signedIn` is true for a request that carries a
 * valid session issued for this app (Clerk checked the token; the `azp` rule of the kit's contract is applied here too, so a
 * session another konradsystems.se project issued, which this app refuses at sign-in, counts as no session).
 */
export type ProxySession = { signedIn: boolean };

export type SessionHandler = (
  request: NextRequest,
  event: NextFetchEvent,
  session: ProxySession,
) => NextResponse | Response | void | Promise<NextResponse | Response | void>;

type Env = Record<string, string | undefined>;

/**
 * The demo login's session: the demo_user cookie, where "signed-out" is nobody and every other value (or none) is a user. A
 * production build holds no demo login (src/lib/auth-mode.ts), so the test on NODE_ENV, which the bundler folds, leaves the
 * cookie's name out of it and the answer there is that nobody is signed in.
 */
const demoSignedIn: (request: NextRequest) => boolean =
  process.env.NODE_ENV === "production" ? () => false : (request) => request.cookies.get("demo_user")?.value !== DEMO_SIGNED_OUT;

/**
 * Clerk's proxy (what createClerkProxy of the kit gives) with one addition: the handler is told whether the request carries a
 * session. The kit's own `withMiddleware` drops Clerk's `auth` argument, and the global `auth()` has no context inside a
 * proxy, so the proxy file asks here. In demo mode there is no Clerk and the demo_user cookie answers. On the chat origin Clerk's proxy
 * does not run at all (its handshake is a redirect between this host and Clerk's Frontend API, which does not complete there, and
 * the origin loads nothing of Clerk's); a request there is signed in when its chat cookie is (src/lib/chat-session.ts), and the
 * Clerk session behind it is checked where the person is read, not here. It needs no store, so
 * this file never imports the database. Built on first use because `next build` runs without the runtime configuration.
 */
export function createSessionProxy(env: Env = process.env) {
  function withMiddleware(handler: SessionHandler) {
    let wrapped: ((request: NextRequest, event: NextFetchEvent) => unknown) | undefined;
    return async (request: NextRequest, event: NextFetchEvent) => {
      const split = authMode(env) === "demo" ? null : chatSplit(env);
      if (split && originOfRequest(request.headers, split) === "chat") {
        return (await handler(request, event, { signedIn: readChatCookie(request.headers) !== null })) as NextResponse | Response | undefined;
      }
      wrapped ??=
        authMode(env) === "demo"
          ? (req, evt) => handler(req, evt, { signedIn: demoSignedIn(req) })
          : clerkMiddleware(async (auth, req, evt) => {
              const { userId, sessionClaims } = await auth();
              const azp = typeof sessionClaims?.azp === "string" ? sessionClaims.azp : null;
              const signedIn = Boolean(userId) && azpAllowed(azp, readConfig(env).allowedOrigins);
              return handler(req, evt, { signedIn });
            });
      return (await wrapped(request, event)) as NextResponse | Response | undefined;
    };
  }
  return { withMiddleware };
}
