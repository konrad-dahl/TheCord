"use client";

import { useEffect } from "react";
import { useAuth } from "@clerk/nextjs";
import { clearDrafts } from "@/components/chat/draftStore";

/**
 * Removes the drafts from this browser whenever Clerk says nobody is signed in, whichever way the person signed out: the
 * buttons of the app, Clerk's account menu, or another tab. Drafts are filed under the person's id and only that person
 * could read them, but what someone was typing should not outlast their session on a shared computer. It acts on Clerk's
 * own state change and not on a timer. Rendered inside ClerkProvider only, so the demo login (which has none) never mounts it.
 */
export default function ClearDraftsWhenSignedOut() {
  const { isLoaded, userId } = useAuth();
  useEffect(() => {
    if (isLoaded && !userId) clearDrafts();
  }, [isLoaded, userId]);
  return null;
}
