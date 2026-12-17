"use client";

import { useEffect } from "react";
import { clearDrafts } from "@/components/chat/draftStore";

/**
 * The part of ClearDraftsWhenSignedOut for a page that has no Clerk (src/site/AppShell.tsx mounts Clerk only for a request with a
 * session, and for the sign-in and invite pages). Such a page was drawn for a request with nobody signed in, so the drafts
 * this browser still holds belong to a session that is over, and they go.
 */
export default function ClearDraftsWithoutClerk() {
  useEffect(() => {
    clearDrafts();
  }, []);
  return null;
}
