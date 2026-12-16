/**
 * The shape of an encrypted file as the server checks it, and nothing more. A file in an end-to-end encrypted conversation is
 * made in the browser (src/lib/e2ee/files.ts, which holds the same numbers; a test keeps the two equal): a 16 byte header,
 * then chunks of 64 KiB of padded file, each sealed with AES-256-GCM and 16 bytes longer. The padding takes the file up to a
 * size bucket, so the stored size says little of the file's real size, and the server refuses any size that is not a bucket.
 * The name, the type, the key and the real length are inside the encrypted message; the server holds none of them.
 */
export const FILE_HEADER_BYTES = 16;
export const FILE_CHUNK_BYTES = 64 * 1024;
export const FILE_TAG_BYTES = 16;

/** The buckets, in whole chunks: four steps to each doubling above eight, so the padding is at most a fifth of the file. */
export const FILE_BUCKET_CHUNKS = [
  1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 20, 24, 28, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448,
] as const;

/** The stored size of a file that takes `chunks` chunks. */
export const encryptedFileSize = (chunks: number) => FILE_HEADER_BYTES + chunks * (FILE_CHUNK_BYTES + FILE_TAG_BYTES);

/** The biggest stored file: the last bucket (a 25 MB file pads into it). */
export const MAX_ENCRYPTED_FILE_BYTES = encryptedFileSize(FILE_BUCKET_CHUNKS[FILE_BUCKET_CHUNKS.length - 1]);

/** Whether a stored size is exactly that of one of the buckets. */
export function isBucketSize(size: number): boolean {
  return FILE_BUCKET_CHUNKS.some((chunks) => encryptedFileSize(chunks) === size);
}

/** What the routes put in the columns that say what a file is: the real name and type are inside the message. */
export const ENCRYPTED_FILE_NAME = "encrypted";
export const ENCRYPTED_FILE_TYPE = "application/octet-stream";
