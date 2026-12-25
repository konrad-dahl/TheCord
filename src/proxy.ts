import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { createSessionProxy } from '@/lib/session-proxy';
import { API_NO_STORE } from '@/lib/api-cache';
import { declaresTooLargeBody } from '@/lib/body-limit';
import { withPath } from '@/site/request-path';
import { BROWSER_COOKIE, BROWSER_COOKIE_MAX_AGE, BROWSER_HEADER, browserCookieDomain, browserIdFromHeader, withBrowserId } from '@/lib/browser-id';
import { CHAT_HEADERS, DATA_CSP, PAGE_CSP_HEADER, chatCsp, generateNonce, pageCsp } from '@/lib/csp';
import { readVoiceConfig } from '@/lib/voice/config';
import { CHAT_HEADER, chatServes, chatSplit, chatTarget, isChatPath, originOfRequest } from '@/lib/chat-origin';
import { currentBuildStop } from '@/lib/build-stop';
import { stopFileResponse, stopResponse } from '@/lib/build-stop-page';
import { langOf, matchRoute } from '@/site/routes';

// Clerk's proxy, or a pass-through in demo mode (the kit decides), which also tells this file whether the request carries a
// session (src/lib/session-proxy.ts). It needs no store, so this file never imports the database.
// Every request also carries its pathname in a header, which the 404 page reads to pick the language of the address.
// A page also gets its Content-Security-Policy here, with a nonce that is new for every request. The policy goes on the
// request as well as the response: Next puts the nonce on its own scripts, and Clerk on its, by reading it from there.
// The routes under /api answer data, and next.config.ts gives them a policy that allows nothing.
// The browser's own id rides along too (src/lib/browser-id.ts), for a request that carries a valid session and for no other:
// a signed-in browser that has none is given a cookie on the answer, and a visitor who only reads the public pages gets no
// cookie from us at all (src/__tests__/waitlist-proxy.test.ts holds it).
function withBrowserCookie(response: NextResponse, browser: { id: string; fresh: boolean }, signedIn: boolean, domain?: string): NextResponse {
  const secure = process.env.NODE_ENV === 'production';
  if (signedIn && domain) {
    // One id for the main host and the chat host: the cookie is set for the main host and everything below it, on every answer
    // with a session (the request cannot say whether the cookie it carries is the old host-only one or this one). The host-only
    // cookie of this host from before is removed in the same answer, so what stays is one cookie with one id.
    // The name is written out here (it is BROWSER_COOKIE) because src/site/storage.ts lists every cookie by its literal name
    response.cookies.set("tc_browser", browser.id, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: "/",
      domain,
      maxAge: BROWSER_COOKIE_MAX_AGE,
    });
    response.headers.append('set-cookie', `${BROWSER_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
    return response;
  }
  if (signedIn && browser.fresh) {
    response.cookies.set("tc_browser", browser.id, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: "/",
      maxAge: BROWSER_COOKIE_MAX_AGE,
    });
  }
  return response;
}

// The chat client runs on its own origin that loads no Clerk script (docs/decisions/chat-origin.md). With the split on,
// a page of the chat client asked for on the main origin goes to the chat origin, and a page of the main origin asked
// for on the chat origin goes back. A redirect carries the path and the query and nothing else.
function crossOrigin(request: NextRequest): NextResponse | null {
  const split = chatSplit();
  const side = split ? originOfRequest(request.headers, split) : null;
  if (!split || !side) return null;
  const { pathname, search } = request.nextUrl;
  if (side === 'chat' && !chatServes(pathname)) return NextResponse.redirect(`${split.main}${pathname}${search}`, 307);
  if (side === 'main' && isChatPath(pathname) && (request.method === 'GET' || request.method === 'HEAD')) {
    return NextResponse.redirect(`${split.chat}${pathname}${search}`, 307);
  }
  return null;
}

// Every chat address on the chat origin is answered with one fixed HTML file (public/chat-shell.html) that loads the chat
// client's bundle; the client reads each screen's data from /api/chat. The shell holds no inline script, so the chat
// origin's policy has no nonce.
const clerkProxy = createSessionProxy().withMiddleware((request, _event, session) => {
  const moved = crossOrigin(request);
  if (moved) return moved;
  const split = chatSplit();
  const onChat = split !== null && originOfRequest(request.headers, split) === 'chat';
  const browser = browserIdFromHeader(request.headers.get('cookie'));
  const cookieDomain = browserCookieDomain(request.headers);
  const headers = withPath(request.headers, request.nextUrl.pathname);
  // The id goes to the route and the cookie goes to the browser only with a session: the id is read by the sign-in sync alone.
  // For every other request the header is dropped, so a value a caller sends never gets through.
  if (session.signedIn) withBrowserId(headers, browser.id);
  else headers.delete(BROWSER_HEADER);
  // Which origin a page is rendered for is decided here and nowhere else: a value a client sends is dropped first
  headers.delete(CHAT_HEADER);
  if (onChat) headers.set(CHAT_HEADER, '1');
  // The newsletter sign-up is open to anyone and sets no cookie, the browser's id included
  if (request.nextUrl.pathname === '/api/waitlist') return NextResponse.next({ request: { headers } });
  if (request.nextUrl.pathname.startsWith('/api/')) return withBrowserCookie(NextResponse.next({ request: { headers } }), browser, session.signedIn, cookieDomain);
  const development = process.env.NODE_ENV !== 'production';
  // The page may reach the media server the voice routes send it to: the same LIVEKIT_URL, read when the request is made
  // (a NEXT_PUBLIC_ name would be fixed when the image is built, and the build does not know the server's address)
  const voiceUrl = readVoiceConfig()?.url;
  // The chat origin's policy has no Clerk host and no nonce in it at all: its pages carry no inline script
  const csp = onChat
    ? chatCsp({ voiceUrl, development })
    : pageCsp({
        nonce: generateNonce(),
        publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
        voiceUrl,
        development,
        // The page that says how the chat's code is checked reads the last outside check from GitHub in the visitor's browser
        connectExtra: matchRoute(langOf(request.nextUrl.pathname), request.nextUrl.pathname)?.key === 'codeCheck' ? ['https://api.github.com'] : [],
      });
  headers.set('content-security-policy', csp);
  let response: NextResponse;
  if (onChat && isChatPath(request.nextUrl.pathname)) {
    const target = chatTarget(request.nextUrl.pathname);
    response = NextResponse.rewrite(new URL(`${target.path}${request.nextUrl.search}`, request.url), { request: { headers }, status: target.status });
  } else {
    response = NextResponse.next({ request: { headers } });
  }
  response.headers.set(PAGE_CSP_HEADER, csp);
  if (onChat) for (const { key, value } of CHAT_HEADERS) response.headers.set(key, value);
  return withBrowserCookie(response, browser, session.signedIn, cookieDomain);
});

// The server's own stop (src/lib/build-stop.ts): while the files the chat client is made of do not match the signed build, the chat
// origin answers its pages with the stop page and its script, style and worker files with a 503. The main origin, the API and the
// published manifest are untouched. A path that only reaches this proxy for this check (Next's static files and the worker, which the
// matcher below adds) goes straight on when nothing is stopped.
function isClientFile(pathname: string): boolean {
  return pathname.startsWith('/_next/static/') || pathname.startsWith('/chat-app/') || pathname === '/chat-sw.js' || pathname === '/chat-shell.html';
}
async function stopGate(request: NextRequest): Promise<NextResponse | null> {
  const { pathname } = request.nextUrl;
  const split = chatSplit();
  const onChat = split !== null && originOfRequest(request.headers, split) === 'chat';
  if (onChat && (isChatPath(pathname) || isClientFile(pathname))) {
    const state = await currentBuildStop();
    if (state.status === 'stopped') return isChatPath(pathname) || pathname === '/chat-shell.html' ? stopResponse(state, split.main) : stopFileResponse(state);
  }
  return pathname.startsWith('/_next/') || pathname === '/chat-sw.js' ? NextResponse.next() : null;
}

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
  const gate = await stopGate(request);
  if (gate) return gate;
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
    // The API paths are in this pattern as well. The chat client's service worker, the push worker and the published build manifest
    // (/.well-known/thecord) are public files that must answer the same to everyone, with no sign-in redirect or handshake.
    '/((?!_next|chat-sw\\.js$|push-sw\\.js$|\\.well-known/thecord/|api/user/avatar/?$|api/servers/[^/]+/icon/?$|api/servers/[^/]+/channels/[^/]+/attachments/?$|api/conversations/[^/]+/attachments/?$).*)',
    // Only for the server's own stop: the chat client's static files and its worker, which stop for nothing else and never reach Clerk
    '/_next/static/:path*',
    '/chat-sw.js',
  ],
};
