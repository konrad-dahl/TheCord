"use client";

import { useSyncExternalStore } from "react";

/** What the browser says about notifications: it has none, it has not been asked, or the person answered. */
export type PermissionState = "unsupported" | "default" | "granted" | "denied";

const listeners = new Set<() => void>();

function read(): PermissionState {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // The person can change the permission in the browser's own site settings at any time: the browser says so.
  let status: PermissionStatus | null = null;
  let closed = false;
  try {
    void navigator.permissions
      ?.query({ name: "notifications" })
      .then((result) => {
        if (closed) return;
        status = result;
        status.onchange = listener;
      })
      .catch(() => {
        // This browser cannot report the change; the page shows the answer it was given when it was last asked
      });
  } catch {
    // No Permissions API
  }

  return () => {
    closed = true;
    listeners.delete(listener);
    if (status) status.onchange = null;
  };
}

/** The permission now, live; null on the server and during the first render, before the browser has been asked. */
export function useNotificationPermission(): PermissionState | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

/**
 * Ask the person. It has to be called from a click: browsers ignore, and some block, a request that no gesture made.
 * Resolves to the answer, which also reaches everything that reads `useNotificationPermission`.
 */
export async function requestNotificationPermission(): Promise<PermissionState> {
  if (typeof Notification === "undefined") return "unsupported";
  try {
    await Notification.requestPermission();
  } catch {
    // The browser refused to ask; the state below says what it is
  }
  for (const listener of [...listeners]) listener();
  return read();
}
