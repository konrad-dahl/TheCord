/**
 * What a file is, found from its first bytes. The type the browser sent with an upload is never read: anyone can claim
 * "image/png" for a page of script, and what the server sends back later must follow what the file is.
 *
 * Only four types are ever shown inline in the chat (INLINE_IMAGE_TYPES). Everything else, SVG and HTML included, is
 * sent as a download (src/app/api/attachments/[id]/route.ts), so a type found here that is not one of the four is
 * only a label.
 */

/** The image types a browser shows inline. The only types served with `Content-Disposition: inline`. */
export const INLINE_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** How many bytes of the start of a file are enough to tell its type. */
export const SNIFF_BYTES = 4096;

/** The type of a file nothing recognised. */
export const UNKNOWN_TYPE = "application/octet-stream";

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/** Whether the bytes at `offset` are exactly `signature`. */
function hasBytes(head: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (head.length < offset + signature.length) return false;
  return signature.every((byte, i) => head[offset + i] === byte);
}

/** The first bytes as lower-case text, for the formats that start with a tag and not with a signature. */
function textStart(head: Uint8Array, limit = 512): string {
  let start = 0;
  // A UTF-8 byte order mark, then white space, may come before the first tag
  if (hasBytes(head, [0xef, 0xbb, 0xbf])) start = 3;
  let out = "";
  for (let i = start; i < Math.min(head.length, start + limit); i++) out += String.fromCharCode(head[i]);
  return out.replace(/^[\s\u0000]+/, "").toLowerCase();
}

/** Whether the bytes read as text: no control characters but tab, line feed, carriage return and form feed, and valid UTF-8. */
function looksLikeText(head: Uint8Array): boolean {
  for (const byte of head) {
    if (byte === 0) return false;
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x0c) return false;
  }
  try {
    // `stream` lets the last character be cut off by the end of what was read
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * The type of a file from its first bytes (up to SNIFF_BYTES of them). An image is one of the four inline types only
 * when its signature says so; markup is reported as what it is (`image/svg+xml`, `text/html`, `application/xml`) so it
 * is never mistaken for an image; text is `text/plain`; the rest that is not recognised is `application/octet-stream`.
 */
export function sniffType(head: Uint8Array): string {
  // Images
  if (hasBytes(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (hasBytes(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (hasBytes(head, ascii("GIF87a")) || hasBytes(head, ascii("GIF89a"))) return "image/gif";
  if (hasBytes(head, ascii("RIFF")) && hasBytes(head, ascii("WEBP"), 8)) return "image/webp";

  // Documents and archives
  if (hasBytes(head, ascii("%PDF-"))) return "application/pdf";
  if (hasBytes(head, [0x50, 0x4b, 0x03, 0x04]) || hasBytes(head, [0x50, 0x4b, 0x05, 0x06]) || hasBytes(head, [0x50, 0x4b, 0x07, 0x08])) {
    return "application/zip";
  }
  if (hasBytes(head, [0x1f, 0x8b, 0x08])) return "application/gzip";
  if (hasBytes(head, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "application/x-7z-compressed";
  if (hasBytes(head, ascii("Rar!"))) return "application/vnd.rar";

  // Audio and video
  if (hasBytes(head, ascii("ftyp"), 4)) {
    if (hasBytes(head, ascii("qt  "), 8)) return "video/quicktime";
    if (hasBytes(head, ascii("M4A "), 8)) return "audio/mp4";
    return "video/mp4";
  }
  if (hasBytes(head, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  if (hasBytes(head, ascii("ID3")) || (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (hasBytes(head, ascii("OggS"))) return "audio/ogg";
  if (hasBytes(head, ascii("fLaC"))) return "audio/flac";
  if (hasBytes(head, ascii("RIFF")) && hasBytes(head, ascii("WAVE"), 8)) return "audio/wav";

  // Markup is named for what it is, so it never passes for an image and is easy to see in a test
  const start = textStart(head);
  if (start.startsWith("<svg") || (start.startsWith("<?xml") && start.includes("<svg")) || start.startsWith("<!doctype svg")) {
    return "image/svg+xml";
  }
  if (
    start.startsWith("<!doctype html") ||
    start.startsWith("<html") ||
    start.startsWith("<head") ||
    start.startsWith("<body") ||
    start.startsWith("<script") ||
    start.startsWith("<iframe") ||
    (start.startsWith("<") && /<(html|script|iframe|body)[\s>]/.test(start))
  ) {
    return "text/html";
  }
  if (start.startsWith("<?xml")) return "application/xml";

  if (head.length > 0 && looksLikeText(head)) return "text/plain";
  return UNKNOWN_TYPE;
}

/** Whether a type is one of the four a browser shows inline in the chat. */
export function isInlineImage(type: string): boolean {
  return INLINE_IMAGE_TYPES.includes(type);
}
