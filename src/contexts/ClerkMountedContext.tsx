"use client";

import { createContext, useContext } from "react";

/**
 * Whether Clerk's provider is mounted around this page. The page frame (src/site/AppShell.tsx) mounts it for a request that
 * carries a session and for the sign-in and invite pages, and for no other: a visitor who only reads the public pages loads no
 * Clerk script. A component that uses a Clerk part (the sign-in button) reads this and draws a link to the sign-in page
 * where there is none. The default is false, so a component rendered outside the frame never reaches for Clerk.
 */
const ClerkMountedContext = createContext(false);

export const ClerkMountedProvider = ClerkMountedContext.Provider;

export function useClerkMounted(): boolean {
  return useContext(ClerkMountedContext);
}
