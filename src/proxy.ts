import { createClerkProxy } from '@konrad-dahl/clerk-kit/next';

// Clerk's proxy, or a pass-through in demo mode (the kit decides). It needs no store, so this file never imports the database.
export default createClerkProxy().middleware;

export const config = {
  matcher: [
    // Every path but Next's own assets: the layout's ClerkProvider reads auth on every page, the not-found page for
    // an unknown file-like path (a stray /sw.js) included, so Clerk's context has to exist there too.
    '/((?!_next).*)',
    '/(api|trpc)(.*)',
  ],
};
