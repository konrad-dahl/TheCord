/**
 * A reader for the part of CBOR (RFC 8949) a WebAuthn response uses: unsigned and negative integers, byte and text
 * strings, arrays, maps, booleans and null, all of definite length. Anything else (floats, tags, indefinite lengths)
 * is refused, and so is nesting deeper than eight levels.
 */
export type CborValue = number | bigint | string | boolean | null | Uint8Array | CborValue[] | Map<CborValue, CborValue>;

export function decodeCbor(bytes: Uint8Array): { value: CborValue; end: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;

  const need = (n: number) => {
    if (at + n > bytes.length) throw new Error("CBOR ends early");
  };
  const length = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) {
      need(1);
      return bytes[at++];
    }
    if (info === 25) {
      need(2);
      const v = view.getUint16(at);
      at += 2;
      return v;
    }
    if (info === 26) {
      need(4);
      const v = view.getUint32(at);
      at += 4;
      return v;
    }
    throw new Error("CBOR length not supported");
  };

  const item = (depth: number): CborValue => {
    if (depth > 8) throw new Error("CBOR nests too deep");
    need(1);
    const head = bytes[at++];
    const major = head >> 5;
    const info = head & 31;
    if (major === 0) return length(info);
    if (major === 1) return -1 - length(info);
    if (major === 2 || major === 3) {
      const size = length(info);
      need(size);
      const slice = bytes.slice(at, at + size);
      at += size;
      return major === 2 ? slice : new TextDecoder("utf-8", { fatal: true }).decode(slice);
    }
    if (major === 4) {
      const size = length(info);
      if (size > bytes.length) throw new Error("CBOR array too long");
      return Array.from({ length: size }, () => item(depth + 1));
    }
    if (major === 5) {
      const size = length(info);
      if (size > bytes.length) throw new Error("CBOR map too long");
      const map = new Map<CborValue, CborValue>();
      for (let i = 0; i < size; i++) {
        const key = item(depth + 1);
        map.set(key, item(depth + 1));
      }
      return map;
    }
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
    }
    throw new Error("CBOR item not supported");
  };

  const value = item(0);
  return { value, end: at };
}
