"use client";

import { useMemo, useSyncExternalStore } from "react";
import { parseMutedServers, withServerMuted } from "@/lib/notifications";

/**
 * The servers this browser does not notify about, kept in the browser under `muted-servers` (a JSON array of server
 * ids; see src/site/storage.ts). The choice belongs to the browser, like the permission it sits beside. A change in
 * this tab reaches this tab's readers through `listeners`, and a change in another tab arrives as the browser's
 * `storage` event, so no reader asks again on a timer.
 */

const listeners = new Set<() => void>();

function readRaw(): string | null {
  try {
    return localStorage.getItem("muted-servers");
  } catch {
    // Storage is switched off in this browser: nothing is muted
    return null;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === "muted-servers" || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The ids of the muted servers, live: it changes when this tab or another one changes the choice. */
export function useMutedServers(): ReadonlySet<string> {
  const raw = useSyncExternalStore(subscribe, readRaw, () => null);
  return useMemo(() => parseMutedServers(raw), [raw]);
}

/** Whether notifications are turned off for a server, read at the moment of the call. */
export function isServerMuted(serverId: string): boolean {
  return parseMutedServers(readRaw()).has(serverId);
}

/** Turn notifications off (`muted` true) or on again for one server. */
export function setServerMuted(serverId: string, muted: boolean): void {
  const next = withServerMuted(parseMutedServers(readRaw()), serverId, muted);
  try {
    localStorage.setItem("muted-servers", JSON.stringify([...next]));
  } catch {
    // Storage refused the write (full, or switched off): the switch stays where it was
  }
  for (const listener of [...listeners]) listener();
}
