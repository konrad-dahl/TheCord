"use client";

/** What the browser says about notifications: it has none, it has not been asked, or the person answered. */
export type PermissionState = "unsupported" | "default" | "granted" | "denied";

/**
 * Ask the person. It has to be called from a click: browsers ignore, and some block, a request that no gesture made.
 * Resolves to the answer, which a browser that blocks notifications already gives without asking.
 */
export async function requestNotificationPermission(): Promise<PermissionState> {
  if (typeof Notification === "undefined") return "unsupported";
  try {
    await Notification.requestPermission();
  } catch {
    // The browser refused to ask; its state below says what it is
  }
  return Notification.permission;
}
