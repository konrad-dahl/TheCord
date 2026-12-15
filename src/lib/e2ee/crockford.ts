/**
 * Crockford's base32 (no I, L, O or U), the form a person copies by hand: the recovery key and the short codes are written in
 * it. Reading is forgiving (lower case, dashes and spaces, and the letters Crockford folds: O is 0, I and L are 1).
 */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function crockfordEncode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** The bytes of a text written in the alphabet, or null when a character is not in it. `length` is the number of bytes wanted. */
export function crockfordDecode(text: string, length: number): Uint8Array | null {
  const clean = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== Math.ceil((length * 8) / 5)) return null;
  const out = new Uint8Array(length);
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8 && at < length) {
      out[at++] = (value >>> (bits - 8)) & 255;
      bits -= 8;
    }
  }
  return at === length ? out : null;
}

/** `ABCDE-FGHJK-...`: groups of `size` characters. */
export function groupText(text: string, size = 5): string {
  return (text.match(new RegExp(`.{1,${size}}`, "g")) ?? []).join("-");
}
