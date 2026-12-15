import { NextResponse } from 'next/server';
import { createClerkProxy } from '@konrad-dahl/clerk-kit/next';
import { withPath } from '@/site/request-path';

// Clerk's proxy, or a pass-through in demo mode (the kit decides). It needs no store, so this file never imports the database.
// Every request also carries its pathname in a header, which the 404 page reads to pick the language of the address.
export default createClerkProxy().withMiddleware((request) =>
  NextResponse.next({ request: { headers: withPath(request.headers, request.nextUrl.pathname) } }),
);

export const config = {
  matcher: [
    // Every path but Next's own assets: the layout's ClerkProvider reads auth on every page, the not-found page for
    // an unknown file-like path (a stray /sw.js) included, so Clerk's context has to exist there too.
    '/((?!_next).*)',
    '/(api|trpc)(.*)',
  ],
};
