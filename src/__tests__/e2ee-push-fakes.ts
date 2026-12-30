// A push service for the tests that run the real engine and the real routes: it takes the server's posts to a subscription's address,
// answers 201 and keeps what was posted. A subscription made here has real keys, so a test can read the body as the browser would.
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { vi } from "vitest";

export function vapidEnv(): Record<string, string> {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  // Node leaves out a private key's leading zeros, about one key in 256, and the app takes 32 bytes only
  const privateKey = Buffer.from(ecdh.getPrivateKey("hex").padStart(64, "0"), "hex");
  return { VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString("base64url"), VAPID_PRIVATE_KEY: privateKey.toString("base64url"), VAPID_SUBJECT: "mailto:ops@thecord.example" };
}

/** Where the test subscriptions point: a known push service's host, under a path no real subscription has. */
export const PUSH_ADDRESS = "https://fcm.googleapis.com/fcm/send/test-";

/** Stands in for `fetch` toward the test subscriptions' push addresses only; everything else goes to the real one. Call `stop` after the test. */
export function pushService() {
  const posted: { url: string; body: Buffer }[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (!String(url).startsWith(PUSH_ADDRESS)) return real(url, init);
    posted.push({ url: String(url), body: Buffer.from(init!.body as Uint8Array) });
    return new Response(null, { status: 201 });
  });
  return {
    posted,
    /** A subscription row for this person (the browser's keys are random: nothing here reads the body). */
    subscribe(db: { tables: { pushSubscription: { rows: Record<string, unknown>[] } } }, userId: string) {
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      const endpoint = `${PUSH_ADDRESS}${randomUUID()}`;
      db.tables.pushSubscription.rows.push({ id: randomUUID(), userId, endpoint, p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url"), language: "en", createdAt: new Date() });
      return endpoint;
    },
    stop: () => vi.stubGlobal("fetch", real),
  };
}
