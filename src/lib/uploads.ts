import { createReadStream, createWriteStream } from "node:fs";
import { once } from "node:events";
import { mkdir, rename, rm, stat, statfs } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { isAttachmentId, MAX_FILE_BYTES } from "./attachments";
import { SNIFF_BYTES } from "./file-type";

/**
 * The files of the attachments on disk. Every write the app makes goes under one folder, UPLOADS_DIR: the production
 * container's root file system is read-only, and the folder is a volume on the host. Without the variable (local
 * development, the tests) a folder in the system's temporary directory is used.
 *
 * A file is stored under its attachment's id, a random UUID the server makes, so the stored name carries nothing a
 * person typed and cannot be a path. The person's own file name is only ever text in the database.
 */

let warnedAboutTemporaryFolder = false;

/**
 * The folder the files live in. Read on every call, so a test can point it somewhere of its own. A production process
 * without UPLOADS_DIR still works, but its files sit in the container's small temporary file system and are gone when it
 * restarts; that is said once in the log, because nothing else would show it.
 */
export function uploadsDir(): string {
  const configured = process.env.UPLOADS_DIR?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production" && !warnedAboutTemporaryFolder) {
    warnedAboutTemporaryFolder = true;
    console.warn("UPLOADS_DIR is not set: uploaded files are kept in the temporary directory and will be lost on a restart");
  }
  return join(tmpdir(), "thecord-uploads");
}

/** Where the file of an attachment is. Throws for anything that is not an attachment id, so no path is ever built from free text. */
export function storedPath(id: string): string {
  if (!isAttachmentId(id)) throw new Error("Not an attachment id");
  return join(uploadsDir(), id);
}

/** The body was longer than the limit. Thrown while the body is still being read, so the rest is never taken. */
export class UploadTooLargeError extends Error {
  constructor() {
    super("The file is larger than the limit");
    this.name = "UploadTooLargeError";
  }
}

/** The body held no bytes. */
export class EmptyUploadError extends Error {
  constructor() {
    super("The file is empty");
    this.name = "EmptyUploadError";
  }
}

/**
 * Write a request body to the folder as the file `id`, and return its size and its first bytes (for the type). The body
 * is a stream written to disk as it arrives, counted as it goes: the read stops with UploadTooLargeError the moment it
 * passes `maxBytes`, so a file of any size costs the server one chunk of memory and at most `maxBytes` of disk, and the
 * part that is left is never read. The bytes go to a temporary name first and are renamed when they are all there, so
 * a download never sees half a file; a failure of any kind removes the temporary file.
 *
 * The body is read by hand and never cancelled when the limit is passed. A request body that arrives chunked is fed by
 * the server as the bytes come in, and cancelling it while it is still being fed makes the server write into a closed
 * stream (`ReadableStream is already closed`), an exception no route can catch. Not reading on is enough: nothing more is
 * taken from the body, the answer goes out, and the server drops what is left with the request.
 */
export async function storeUpload(
  body: ReadableStream<Uint8Array>,
  id: string,
  maxBytes = MAX_FILE_BYTES,
): Promise<{ size: number; head: Uint8Array }> {
  const target = storedPath(id);
  await mkdir(uploadsDir(), { recursive: true, mode: 0o700 });
  const temporary = join(uploadsDir(), `.incoming-${randomUUID()}`);

  let size = 0;
  const heads: Buffer[] = [];
  let headLength = 0;
  const reader = body.getReader();
  const file = createWriteStream(temporary, { flags: "wx", mode: 0o600 });
  let writeError: Error | null = null;
  file.on("error", (error) => {
    writeError = error;
  });

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (writeError) throw writeError;
      if (done) break;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      size += chunk.length;
      if (size > maxBytes) throw new UploadTooLargeError();
      if (headLength < SNIFF_BYTES) {
        const part = chunk.subarray(0, SNIFF_BYTES - headLength);
        heads.push(Buffer.from(part));
        headLength += part.length;
      }
      if (!file.write(chunk)) await once(file, "drain");
    }
    await new Promise<void>((resolve, reject) => {
      if (writeError) return reject(writeError);
      file.once("error", reject);
      file.end(resolve);
    });
    if (size === 0) throw new EmptyUploadError();
    await rename(temporary, target);
  } catch (error) {
    file.destroy();
    // The temporary name is removed only once the file is closed, or a late open could make it again
    if (!file.closed) await once(file, "close").catch(() => undefined);
    reader.releaseLock();
    await rm(temporary, { force: true });
    throw error;
  }
  return { size, head: Buffer.concat(heads) };
}

/**
 * The bytes free for this process on the disk the uploads folder is on, or null when the disk cannot be asked (said in
 * the log; the caller then lets the upload go on, since a refusal on a guess would stop every upload for good). The
 * folder is made first, so the first upload to a fresh volume asks the right disk.
 */
export async function freeUploadBytes(): Promise<number | null> {
  try {
    await mkdir(uploadsDir(), { recursive: true, mode: 0o700 });
    const info = await statfs(uploadsDir());
    return Number(info.bavail) * Number(info.bsize);
  } catch (error) {
    console.error("Could not read the free space of the uploads folder:", error);
    return null;
  }
}

/** A readable stream of a stored file for a response, or null when the file is not on disk. */
export async function openStored(id: string): Promise<ReadableStream<Uint8Array> | null> {
  const path = storedPath(id);
  try {
    if (!(await stat(path)).isFile()) return null;
  } catch {
    return null;
  }
  return Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>;
}

/**
 * Remove the files of attachments whose rows are gone (or going). Called after the database delete has committed, never
 * before: a delete that fails must leave the files in place. A file that cannot be removed is logged and does not fail
 * the request; with no row it can no longer be served, it only takes up disk.
 */
export async function removeStoredFiles(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    try {
      await rm(storedPath(id), { force: true });
    } catch (error) {
      console.error(`Could not remove the stored file of attachment ${id}:`, error);
    }
  }
}
