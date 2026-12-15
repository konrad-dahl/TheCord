"use client";

import { parseMutedServers } from "@/lib/notifications";

/**
 * The browser-only mute list this app used to keep under `muted-servers` (see src/site/storage.ts) is moved to the
 * person's account once: sent to POST /api/me/notification-import, then deleted from the browser. When the request
 * fails the list stays, and the next page load tries again; after it succeeds the account is the only place the setting
 * lives. A server the person already chose a level for on their account keeps that level.
 */
export async function moveLegacyMutedServers(): Promise<boolean> {
  let raw: string | null;
  try {
    raw = localStorage.getItem("muted-servers");
  } catch {
    // Storage is switched off in this browser: there is nothing to move
    return false;
  }
  if (raw === null) return false;

  const mutedServers = parseMutedServers(raw);
  if (mutedServers.length > 0) {
    try {
      const res = await fetch("/api/me/notification-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ mutedServers }),
      });
      if (!res.ok) return false;
    } catch {
      return false;
    }
  }
  try {
    localStorage.removeItem("muted-servers");
  } catch {
    // Not removable now: it is moved again next time, which changes nothing the second time
  }
  return mutedServers.length > 0;
}
