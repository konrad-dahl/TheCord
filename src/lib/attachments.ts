import type { Prisma } from "@prisma/client";
import { isInlineImage } from "./file-type";

/**
 * Files on messages: the limits and the shapes the server and the browser share. Nothing here touches the disk or the
 * database (that is src/lib/uploads.ts), so the composer and the message list import it too.
 */

/** The biggest file the app takes, in bytes: 25 MB. The budgets below and the free-space floor are what keep the volume from filling up. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/**
 * The bytes one person may have stored in all: every file they uploaded, sent or waiting, in channels and in
 * conversations. 250 MB is ten files of the largest size, or about eighty phone photographs; docs/engineering.md says why.
 */
export const MAX_BYTES_PER_USER = 250 * 1024 * 1024;
/**
 * The bytes one server may have stored in its channels, whoever uploaded them. For the design scale of 100 members that
 * is 50 MB each on average, which is 5 GB; docs/engineering.md says why. Files in conversations belong to no server and count
 * only against their uploader.
 */
export const MAX_BYTES_PER_SERVER = 5 * 1024 * 1024 * 1024;
/**
 * Uploads are refused (507) while the disk under the uploads folder has less than this many bytes free, so a full disk
 * never takes the database's or the app's own writes with it. Everything but uploading goes on working.
 */
export const MIN_FREE_DISK_BYTES = 2 * 1024 * 1024 * 1024;
/** Files on one message. */
export const MAX_FILES_PER_MESSAGE = 5;
/** Files a person may have uploaded and not yet sent, across the app. Keeps a stuck client from filling the disk. */
export const MAX_PENDING_PER_USER = 20;
/** How long an upload that was never sent is kept. */
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
/** The longest file name stored, extension included. */
export const MAX_NAME_LENGTH = 150;

/**
 * An attachment as the browser gets it, in a message from the list, from the stream and from a send. The bytes are
 * fetched from `attachmentUrl(id)`, which asks the server whether this person may read them every time.
 */
export interface AttachmentWire {
  id: string;
  /** The file's own name, cleaned. */
  name: string;
  /** The type found from the file's bytes. */
  type: string;
  /** Bytes. */
  size: number;
  /**
   * Set on a file of an end-to-end encrypted channel: the server holds ciphertext it cannot name or type, so the name, type and size
   * above are the sender's, read from the decrypted message, and the bytes are opened on the device (`messageId` and `index` say
   * which file) and never fetched from `attachmentUrl`. `ref` is what the composer holds for a file it has encrypted and uploaded, and
   * is read only by the device's own code.
   */
  sealed?: { messageId: string; index: number; ref?: unknown };
}

/** Where a file is fetched. `download` asks for a download even for an image. */
export function attachmentUrl(id: string, download = false): string {
  return `/api/attachments/${id}${download ? "?download=1" : ""}`;
}

/** Whether the chat shows this file as a picture: only png, jpeg, gif and webp. */
export function isImageAttachment(attachment: Pick<AttachmentWire, "type">): boolean {
  return isInlineImage(attachment.type);
}

/** An id as the database makes it (a UUID): the only shape the routes accept before they build a path from it. */
export function isAttachmentId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/** "812 B", "4.3 KB", "12 MB": a size a person reads. Decimal point, not comma, so the text is the same in both languages. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
}

// Characters that can make a name lie about itself or that no file system takes: control characters, the right-to-left
// and other direction marks and isolates (they flip the end of "report-gpj.exe"), zero-width characters and the
// byte order mark, path separators, and the ones Windows refuses.
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\\/<>:"|?*]/g;

/**
 * A file name that is safe to store, to show and to put in a header. Directory parts are cut (a browser sends the bare
 * name, an API client may send a path), unsafe characters are replaced, leading dots and white space go (no hidden
 * file, no name that is only an extension), and a long name is shortened in the middle so its extension stays.
 * Never empty: a name with nothing left is "file".
 */
export function cleanFileName(raw: string): string {
  let name = String(raw ?? "");
  // Whatever follows the last separator is the name
  name = name.replace(/^[\s\S]*[\\/]/, "");
  name = name
    .normalize("NFC")
    .replace(UNSAFE_NAME_CHARS, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();

  if (name.length > MAX_NAME_LENGTH) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = name.slice(0, MAX_NAME_LENGTH - extension.length).trimEnd() + extension;
  }
  // A name of nothing but replaced characters says nothing; a bare "_" is no better than no name
  return /^[_ .]*$/.test(name) ? "file" : name;
}

/**
 * A name in two parts for a line that has room for the end of it only: the start may be cut with an ellipsis, the end
 * (the last characters, the extension with them) always shows. A short name has no end part.
 */
export function splitName(name: string, tail = 8): { start: string; end: string } {
  if (name.length <= tail + 4) return { start: name, end: "" };
  return { start: name.slice(0, name.length - tail), end: name.slice(name.length - tail) };
}

/**
 * The Content-Disposition header for a file: `inline` or `attachment`, with the name cleaned once more (a row written by
 * an older version or by hand is cleaned too) in two forms. `filename` is plain ASCII for old clients, `filename*` is
 * the UTF-8 name of RFC 6266 and RFC 5987, percent-encoded so no quote or line break can end the header value early.
 */
export function contentDisposition(disposition: "inline" | "attachment", fileName: string): string {
  const name = cleanFileName(fileName);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\%]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** What a query reads of an attachment to describe it to a client. Every field is named, so no column added later reaches a browser. */
export const ATTACHMENT_SELECT = { id: true, fileName: true, contentType: true, size: true } as const satisfies Prisma.AttachmentSelect;

/** An attachment as a query reads it with ATTACHMENT_SELECT. */
export interface AttachmentRow {
  id: string;
  fileName: string;
  contentType: string;
  size: number;
}

/** The wire shape of an attachment: the name is cleaned once more on the way out. */
export function toAttachmentWire(row: AttachmentRow): AttachmentWire {
  return { id: row.id, name: cleanFileName(row.fileName), type: row.contentType, size: row.size };
}
