import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { createClerkProxy } from '@konrad-dahl/clerk-kit/next';
import { declaresTooLargeBody } from '@/lib/body-limit';
import { withPath } from '@/site/request-path';

// Clerk's proxy, or a pass-through in demo mode (the kit decides). It needs no store, so this file never imports the database.
// Every request also carries its pathname in a header, which the 404 page reads to pick the language of the address.
const clerkProxy = createClerkProxy().withMiddleware((request) =>
  NextResponse.next({ request: { headers: withPath(request.headers, request.nextUrl.pathname) } }),
);

// Next copies a request body for this proxy before it runs, up to proxyClientMaxBodySize (1 MB, in next.config.ts), so
// the copy a visitor who is not signed in can make us hold is 1 MB. A request that says it is bigger is answered here
// before Clerk is asked anything, and the connection is closed so the rest of the body is not read. A body that does
// not say its size (chunked) is cut at 1 MB by the copy and reaches the route cut, which refuses it as invalid.
export default function proxy(request: NextRequest, event: NextFetchEvent) {
  if (declaresTooLargeBody(request.headers)) {
    return NextResponse.json({ error: 'The request is larger than 1 MB' }, { status: 413, headers: { Connection: 'close' } });
  }
  return clerkProxy(request, event);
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
