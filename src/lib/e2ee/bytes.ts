/** Bytes as the routes carry them: base64url (RFC 4648, no padding) inside JSON; and the frames the wasm module speaks. */

export function toB64u(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** base64 uses a plus and a slash where base64url uses a minus and an underscore. */
const PLUS = String.fromCharCode(43);
const SLASH = String.fromCharCode(47);

export function fromB64u(text: string): Uint8Array {
  const padded = text.replace(/-/g, PLUS).replace(/_/g, SLASH) + "===".slice((text.length + 3) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A list of byte strings as one: each is a u32 big-endian length, then its bytes. */
export function putFrames(list: Uint8Array[]): Uint8Array {
  let size = 0;
  for (const item of list) size += 4 + item.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const item of list) {
    view.setUint32(at, item.length);
    out.set(item, at + 4);
    at += 4 + item.length;
  }
  return out;
}

export function readFrames(buf: Uint8Array): Uint8Array[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: Uint8Array[] = [];
  let at = 0;
  while (at < buf.length) {
    if (buf.length - at < 4) throw new Error("bad frames");
    const n = view.getUint32(at);
    at += 4;
    if (buf.length - at < n) throw new Error("bad frames");
    out.push(buf.subarray(at, at + n));
    at += n;
  }
  return out;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const utf8 = (text: string) => encoder.encode(text);
export const text = (bytes: Uint8Array) => decoder.decode(bytes);

/**
 * A map with nothing in it, not even what every object inherits. What a device keeps is looked up by ids the server gives: in an ordinary
 * object "__proto__" or "constructor" would find something there, and writing to that would change every object of the page.
 */
export const bare = <T>(entries?: Iterable<readonly [string, T]>): Record<string, T> => {
  const map = Object.create(null) as Record<string, T>;
  for (const [key, value] of entries ?? []) map[key] = value;
  return map;
};
/** What a device kept, read back: every object in it is a `bare` map. */
export const parseKept = (bytes: Uint8Array): unknown =>
  JSON.parse(text(bytes), (_, value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? bare(Object.entries(value)) : value));

export const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}
export function readU32(bytes: Uint8Array): number {
  if (bytes.length !== 4) throw new Error("bad number");
  return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
}
/** A time in milliseconds as 8 bytes (big-endian); it stays far below 2^53. */
export function u64(value: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value));
  return out;
}
export function readU64(bytes: Uint8Array): number {
  if (bytes.length !== 8) throw new Error("bad number");
  return Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0));
}
