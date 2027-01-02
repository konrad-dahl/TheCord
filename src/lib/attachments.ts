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
 * is 10 MB each on average, which is 1 GB; docs/engineering.md says why. Files in conversations belong to no server and count
 * only against their uploader and the total below.
 */
export const MAX_BYTES_PER_SERVER = 1024 * 1024 * 1024;
/**
 * The bytes all files may take together, everybody's, in servers and conversations: 2 GB. Anybody can sign up, so the budgets above do
 * not bound what is stored in all; this does, and leaves the rest of the disk to the database and the other sites. At it every upload is
 * answered 507, and messages go on.
 */
export const MAX_BYTES_IN_ALL = 2 * 1024 * 1024 * 1024;
/**
 * Uploads, messages, blobs and commits that add devices are refused (507) while the disk under the uploads folder has less than this many
 * bytes free, 5 GiB. The database and other sites are on the same disk, and a full disk would take them all with it. Reading, and taking
 * somebody out of a group, go on working (src/lib/e2ee-server/storage.ts).
 */
export const MIN_FREE_DISK_BYTES = 5 * 1024 * 1024 * 1024;
/** Files on one message. */
export const MAX_FILES_PER_MESSAGE = 5;
/** Files a person may have uploaded and not yet sent, across the app. Keeps a stuck client from filling the disk. */
export const MAX_PENDING_PER_USER = 20;
/** How long an upload that was never sent is kept. */
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * A file on a message as the page shows it. The name, the type and the size are the sender's, read from the decrypted
 * message; the server holds ciphertext it cannot name or type.
 */
export interface AttachmentWire {
  id: string;
  /** The file's own name. */
  name: string;
  type: string;
  /** Bytes. */
  size: number;
  /**
   * Which file of which message it is, for the device that fetches the ciphertext and opens it. `ref` is what the composer holds for a
   * file it has encrypted and uploaded, and is read only by the device's own code.
   */
  sealed?: { messageId: string; index: number; ref?: unknown };
}

/** Where the ciphertext of a file is fetched. */
export function attachmentUrl(id: string): string {
  return `/api/attachments/${id}`;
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

/**
 * A name in two parts for a line that has room for the end of it only: the start may be cut with an ellipsis, the end
 * (the last characters, the extension with them) always shows. A short name has no end part.
 */
export function splitName(name: string, tail = 8): { start: string; end: string } {
  if (name.length <= tail + 4) return { start: name, end: "" };
  return { start: name.slice(0, name.length - tail), end: name.slice(name.length - tail) };
}
