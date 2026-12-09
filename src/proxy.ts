import { createClerkProxy } from '@konrad-dahl/clerk-kit/next';

// Clerk's proxy, or a pass-through in demo mode (the kit decides). It needs no store, so this file never imports the database.
export default createClerkProxy().middleware;

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',
  ],
};
