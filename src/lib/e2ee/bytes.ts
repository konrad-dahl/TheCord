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
