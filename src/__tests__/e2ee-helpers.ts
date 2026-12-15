// What the end-to-end encryption tests share: a signed-in person, requests to the real routes, bytes made the way a browser
// makes them, and a stand-in for the browser's side of the key exchange (random bytes where MLS would put its own, and real
// AES-GCM for a message, so the text the database holds is as unreadable as a real ciphertext).
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { NextRequest } from "next/server";

type Person = { id: string; name: string; email: string };
/** Who is signed in for the call being made: per call, so calls made at the same moment keep their own person. */
const signedIn = new AsyncLocalStorage<{ person: Person | null }>();
export const session = {
  get person(): Person | null {
    return signedIn.getStore()?.person ?? null;
  },
};

export const people = {
  alice: { id: "u-alice", name: "Anna Svensson", email: "anna@example.test" },
  bob: { id: "u-bob", name: "Bertil Karlsson", email: "bertil@example.test" },
  carol: { id: "u-carol", name: "Cecilia Lindqvist", email: "cecilia@example.test" },
  dave: { id: "u-dave", name: "David Nyström", email: "david@example.test" },
};
export type Who = keyof typeof people;

export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
export const noise = (n: number) => randomBytes(n);

type Params = Record<string, string>;
type Handler = (req: NextRequest, context: { params: Promise<Params> }) => Promise<Response>;

/** One call to a route as `who` (nobody when undefined): the answer's status and its JSON body (or the raw bytes). */
export async function call(
  handler: unknown,
  who: Who | undefined,
  options: { method?: string; url?: string; params?: Params; body?: unknown; raw?: Uint8Array; contentType?: string; headers?: Record<string, string> } = {},
) {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { ...options.headers };
  let body: BodyInit | undefined;
  if (options.raw) {
    headers["content-type"] = options.contentType ?? "application/octet-stream";
    body = options.raw as unknown as BodyInit;
  } else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }
  const request = new NextRequest(options.url ?? "http://localhost/api/e2ee", { method, headers, body });
  const response = await signedIn.run({ person: who ? people[who] : null }, () => (handler as Handler)(request, { params: Promise.resolve(options.params ?? {}) }));
  const type = response.headers.get("content-type") ?? "";
  const data = type.includes("application/json") ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { status: response.status, data, headers: response.headers };
}

/** What a browser makes for one device: an id, a certificate, key packages. */
export function makeDevice() {
  return { deviceId: randomUUID(), certificate: b64(noise(300)) };
}
export function makeKeyPackage(options: { lastResort?: boolean; expiresInMs?: number } = {}) {
  return {
    ref: b64(noise(32)),
    keyPackage: b64(noise(900)),
    lastResort: options.lastResort,
    expiresAt: new Date(Date.now() + (options.expiresInMs ?? 7 * 24 * 60 * 60_000)).toISOString(),
  };
}

/** A message as a group would hold it: AES-256-GCM with a key only the test knows, a nonce, the tag. */
export function seal(text: string, key: Buffer): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return b64(Buffer.concat([nonce, body, cipher.getAuthTag()]));
}
