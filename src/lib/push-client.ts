"use client";

import { requestNotificationPermission } from "@/components/notifications/permission";

/**
 * The browser's half of Web Push to a closed browser (while the encryption switch is on): a worker that shows the alert
 * (public/push-sw.js, in a folder of its own that no page is served from) and a subscription the server keeps. The person turns it on
 * from the settings page with a click; nothing is registered or asked before that.
 */

export const PUSH_WORKER = "/push-sw.js";
export const PUSH_SCOPE = "/e2ee-push/";

export type PushLanguage = "en" | "sv";

export function pushSupported(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof PushManager !== "undefined" && typeof Notification !== "undefined";
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  return navigator.serviceWorker.getRegistration(PUSH_SCOPE);
}

/** Whether this browser holds a push subscription made here. */
export async function pushOn(): Promise<boolean> {
  if (!pushSupported()) return false;
  return (await (await registration())?.pushManager.getSubscription()) != null;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** The bytes of a base64url key (the VAPID public key, as the browser's subscribe takes it). */
const keyBytes = (key: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(new ArrayBuffer(Math.floor((key.length * 6) / 8)));
  let bits = 0;
  let held = 0;
  let at = 0;
  for (const char of key) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) continue;
    held = (held << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (held >> bits) & 255;
    }
  }
  return out;
};

export type EnableResult = "on" | "denied" | "unavailable" | "failed";

/** Asks for permission, subscribes this browser and tells the server. Call it from a click. */
export async function enablePush(language: PushLanguage): Promise<EnableResult> {
  if (!pushSupported()) return "unavailable";
  try {
    const keyAnswer = await fetch("/api/e2ee/push", { credentials: "include" });
    if (!keyAnswer.ok) return "failed";
    const { publicKey } = (await keyAnswer.json()) as { publicKey: string | null };
    if (!publicKey) return "unavailable";
    if ((await requestNotificationPermission()) !== "granted") return "denied";
    await navigator.serviceWorker.register(PUSH_WORKER, { scope: PUSH_SCOPE });
    const ready = await navigator.serviceWorker.ready.then(() => registration());
    if (!ready) return "failed";
    const subscription = (await ready.pushManager.getSubscription()) ?? (await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
    const json = subscription.toJSON();
    const saved = await fetch("/api/e2ee/push", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, language }),
    });
    return saved.ok ? "on" : "failed";
  } catch {
    return "failed";
  }
}

/** Forgets this browser's subscription, on the server and in the browser. */
export async function disablePush(): Promise<boolean> {
  if (!pushSupported()) return true;
  try {
    const subscription = await (await registration())?.pushManager.getSubscription();
    if (!subscription) return true;
    const removed = await fetch("/api/e2ee/push", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    if (!removed.ok) return false;
    await subscription.unsubscribe();
    return true;
  } catch {
    return false;
  }
}
