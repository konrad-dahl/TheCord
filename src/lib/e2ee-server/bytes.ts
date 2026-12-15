import { z } from "zod";

/**
 * Every value the browser sends that the server cannot read is bytes in base64url (RFC 4648, no padding) inside the JSON, and
 * comes back the same way. The size rule is on the decoded bytes. A string that is not canonical base64url (a stray character,
 * padding, a length no byte count gives) is refused, so one value has one text.
 */
const B64URL = /^[A-Za-z0-9_-]*$/;

export function encodeBytes(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/** The bytes of a base64url text, or null when it is not canonical. */
export function decodeBytes(text: string): Buffer | null {
  if (!B64URL.test(text) || text.length % 4 === 1) return null;
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : null;
}

/** A zod schema for bytes between `min` and `max` long (inclusive); parses to a Buffer. */
export function bytesSchema(max: number, min = 1) {
  return z
    .string()
    .max(Math.ceil((max * 4) / 3) + 4, "The value is too large")
    .transform((text, ctx) => {
      const bytes = decodeBytes(text);
      if (!bytes) {
        ctx.addIssue({ code: "custom", message: "Not base64url" });
        return z.NEVER;
      }
      if (bytes.length < min || bytes.length > max) {
        ctx.addIssue({ code: "custom", message: bytes.length > max ? "The value is too large" : "The value is too small" });
        return z.NEVER;
      }
      return bytes;
    });
}
