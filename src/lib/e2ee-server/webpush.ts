import { createCipheriv, createECDH, createPrivateKey, createSign, hkdfSync, randomBytes } from "node:crypto";

/**
 * Web Push on node:crypto: the message encryption of RFC 8291 (aes128gcm, RFC 8188) and the VAPID authorisation of RFC 8292,
 * with no package. The payload is encrypted to the browser's own key, so the push service that carries it reads nothing.
 */

export interface VapidConfig {
  /** The public key, the 65 bytes of an uncompressed P-256 point, base64url (what the browser subscribes with). */
  publicKey: string;
  /** The private key, the 32 bytes of the scalar, base64url. */
  privateKey: string;
  /** A `mailto:` or `https:` address the push service can reach the operator at. */
  subject: string;
}

export interface PushTarget {
  endpoint: string;
  /** The browser's public key, base64url. */
  p256dh: string;
  /** The browser's 16-byte authentication secret, base64url. */
  auth: string;
}

const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const fromB64u = (text: string) => Buffer.from(text, "base64url");

/** The VAPID keys of the environment, or null when push is not set up (no key, a key of the wrong size, no subject). */
export function vapidConfig(env: Record<string, string | undefined> = process.env): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (!/^(mailto:|https:\/\/)/.test(subject)) return null;
  if (fromB64u(publicKey).length !== 65 || fromB64u(publicKey)[0] !== 4 || fromB64u(privateKey).length !== 32) return null;
  return { publicKey, privateKey, subject };
}

/**
 * The push services of the browsers TheCord runs in. A browser's subscription names its maker's service, and the server
 * posts to no other host: the address comes from the client, so anything else is somebody choosing where the server calls.
 * A host is named exactly; a name that starts with a dot covers the hosts below it, which these services number or rename.
 */
export const PUSH_SERVICES: readonly string[] = [
  "fcm.googleapis.com", // Chrome and the browsers built on it
  "android.googleapis.com", // Chrome's older subscriptions
  ".push.services.mozilla.com", // Firefox
  ".push.apple.com", // Safari
  ".notify.windows.com", // Edge on Windows
];

/** Whether an endpoint is one this server may post to: https, a host of a known push service, and no port or login. */
export function isPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICES.some((service) => (service.startsWith(".") ? host.endsWith(service) : host === service));
}

/** The `Authorization` header of RFC 8292 for a push to this endpoint: a short-lived ES256 token naming the push service. */
export function vapidAuthorization(endpoint: string, config: VapidConfig, nowMs: number = Date.now()): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: config.subject })));
  const point = fromB64u(config.publicKey);
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: config.privateKey, x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33, 65)) }, format: "jwk" });
  const signature = createSign("SHA256").update(`${header}.${claims}`).sign({ key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${config.publicKey}`;
}

/**
 * The body of a push message, encrypted for one browser (RFC 8291 section 3 and 4, one record of RFC 8188). The key the
 * sender makes is used once. `fixed` is for a test that checks the output against known values.
 */
export function encryptPayload(plaintext: Uint8Array, target: Pick<PushTarget, "p256dh" | "auth">, fixed?: { privateKey: Buffer; salt: Buffer }): Buffer {
  const userAgentPublic = fromB64u(target.p256dh);
  const authSecret = fromB64u(target.auth);
  if (userAgentPublic.length !== 65 || userAgentPublic[0] !== 4 || authSecret.length !== 16) throw new Error("Not a push subscription key");
  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.privateKey);
  else ecdh.generateKeys();
  const serverPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(userAgentPublic);
  const salt = fixed?.salt ?? randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), userAgentPublic, serverPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  const recordSize = 4096;
  // One record: the data, then the delimiter byte 0x02 that marks the last record
  const record = Buffer.concat([Buffer.from(plaintext), Buffer.from([2])]);
  if (record.length + 16 > recordSize) throw new Error("The payload does not fit one record");
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const sealed = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(recordSize);
  return Buffer.concat([salt, size, Buffer.from([serverPublic.length]), serverPublic, sealed]);
}

/** What happened to one push: it was taken, the subscription is gone for good (delete it), or it did not go through. */
export type PushResult = "sent" | "gone" | "failed";

const PUSH_TIMEOUT_MS = 10_000;

/** Posts one encrypted message to the push service of the browser's subscription. */
export async function sendPush(target: PushTarget, payload: string, config: VapidConfig): Promise<PushResult> {
  if (!isPushEndpoint(target.endpoint)) return "gone";
  try {
    const body = encryptPayload(Buffer.from(payload, "utf8"), target);
    const response = await fetch(target.endpoint, {
      method: "POST",
      headers: {
        Authorization: vapidAuthorization(target.endpoint, config),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(body.length),
        TTL: "86400",
        Urgency: "high",
      },
      body: new Uint8Array(body),
      redirect: "manual",
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (response.status === 404 || response.status === 410) return "gone";
    return response.status >= 200 && response.status < 300 ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
