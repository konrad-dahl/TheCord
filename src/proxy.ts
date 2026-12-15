import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { createClerkProxy } from '@konrad-dahl/clerk-kit/next';
import { API_NO_STORE } from '@/lib/api-cache';
import { declaresTooLargeBody } from '@/lib/body-limit';
import { withPath } from '@/site/request-path';
import { BROWSER_COOKIE, BROWSER_COOKIE_MAX_AGE, browserIdFor, withBrowserId } from '@/lib/browser-id';
import { DATA_CSP, PAGE_CSP_HEADER, generateNonce, pageCsp } from '@/lib/csp';

// Clerk's proxy, or a pass-through in demo mode (the kit decides). It needs no store, so this file never imports the database.
// Every request also carries its pathname in a header, which the 404 page reads to pick the language of the address.
// A page also gets its Content-Security-Policy here, with a nonce that is new for every request. The policy goes on the
// request as well as the response: Next puts the nonce on its own scripts, and Clerk on its, by reading it from there.
// The routes under /api answer data, and next.config.ts gives them a policy that allows nothing.
// The browser's own id rides along too (src/lib/browser-id.ts): a browser that has none is given a cookie on the answer.
function withBrowserCookie(response: NextResponse, browser: { id: string; fresh: boolean }): NextResponse {
  if (browser.fresh) {
    // The name is written out here (it is BROWSER_COOKIE) because src/site/storage.ts lists every cookie by its literal name
    response.cookies.set("tc_browser", browser.id, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: "/",
      maxAge: BROWSER_COOKIE_MAX_AGE,
    });
  }
  return response;
}

const clerkProxy = createClerkProxy().withMiddleware((request) => {
  const browser = browserIdFor(request.cookies.get(BROWSER_COOKIE)?.value);
  const headers = withBrowserId(withPath(request.headers, request.nextUrl.pathname), browser.id);
  // The newsletter sign-up is open to anyone and sets no cookie, the browser's id included
  if (request.nextUrl.pathname === '/api/waitlist') return NextResponse.next({ request: { headers } });
  if (request.nextUrl.pathname.startsWith('/api/')) return withBrowserCookie(NextResponse.next({ request: { headers } }), browser);
  const csp = pageCsp({
    nonce: generateNonce(),
    publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    voiceUrl: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    development: process.env.NODE_ENV !== 'production',
  });
  headers.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(PAGE_CSP_HEADER, csp);
  return withBrowserCookie(response, browser);
});

// Next copies a request body for this proxy before it runs, up to proxyClientMaxBodySize (1 MB, in next.config.ts), so
// the copy a visitor who is not signed in can make us hold is 1 MB. A request that says it is bigger is answered here
// before Clerk is asked anything, and the connection is closed so the rest of the body is not read. A body that does
// not say its size (chunked) is cut at 1 MB by the copy and reaches the route cut, which refuses it as invalid.
export default async function proxy(request: NextRequest, event: NextFetchEvent) {
  if (declaresTooLargeBody(request.headers)) {
    return NextResponse.json(
      { error: 'The request is larger than 1 MB' },
      { status: 413, headers: { Connection: 'close', 'Content-Security-Policy': DATA_CSP, 'Cache-Control': API_NO_STORE } },
    );
  }
  const response = await clerkProxy(request, event);
  // What Clerk answers itself (a redirect to sign in, a handshake) is not a page, so it can load nothing. A page already
  // carries its own policy, in whichever header PAGE_CSP_HEADER names, and never gets this one on top: two policies are
  // both enforced, and this one would stop every script on the page (live 2026-12-15, when the page's went report-only).
  if (response && !response.headers.has('Content-Security-Policy') && !response.headers.has(PAGE_CSP_HEADER)) {
    response.headers.set('Content-Security-Policy', DATA_CSP);
  }
  return response;
}

// The four upload routes are the only ones that take a body over 1 MB (25 MB for a file, 2 MB for a picture):
//   /api/servers/[id]/channels/[channelId]/attachments, /api/conversations/[id]/attachments,
//   /api/user/avatar and /api/servers/[id]/icon.
// The proxy does not run on them, because it would copy the body of every request, signed in or not, and the copy of a
// 25 MB file is 25 MB of memory held for whoever asks. Without the proxy the route reads the body as a stream, and it
// asks who is calling before it reads a byte: those routes read the session with `outsideProxy` (src/lib/auth.ts).
// A route that is added here has to do the same, and one that is not listed here must not take a large body.
export const config = {
  matcher: [
    // Every path but Next's own assets and the upload routes: the layout's ClerkProvider reads auth on every page, the
    // not-found page for an unknown file-like path (a stray /sw.js) included, so Clerk's context has to exist there too.
    // The API paths are in this pattern as well.
    '/((?!_next|api/user/avatar/?$|api/servers/[^/]+/icon/?$|api/servers/[^/]+/channels/[^/]+/attachments/?$|api/conversations/[^/]+/attachments/?$).*)',
  ],
};
