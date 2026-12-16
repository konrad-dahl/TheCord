import { concat, readU32, u32, utf8 } from "./bytes";

/**
 * Files in an encrypted conversation: chunked AEAD, padded to a size bucket (D-0417, D-0423; audit 2.2.12).
 *
 * A file is cut into chunks of 64 KiB, each sealed with AES-256-GCM under a key made for that file alone. The key lives only in
 * the encrypted message that names the file; the server stores what this module makes and nothing else. The nonce of a chunk is
 * a random 7 byte prefix, the chunk's number (4 bytes) and a byte that is 1 for the last chunk, and the associated data is the
 * header, the number and that byte: so a chunk moved, repeated, dropped or cut off at the end is refused as surely as a flipped
 * bit (the STREAM construction of Hoang, Reyhanitabar, Rogaway and Vizár). The file is padded with zeros to a bucket, a whole
 * number of chunks from a short ladder, before it is sealed, so the stored size says little of the real one; the real size, the
 * name and the type are in the message.
 *
 * The bucket ladder is the server's (src/lib/e2ee-server/files.ts, which refuses any other stored size); a test holds the two equal.
 */
export const FILE_HEADER_BYTES = 16;
export const FILE_CHUNK_BYTES = 64 * 1024;
export const FILE_TAG_BYTES = 16;
export const FILE_KEY_BYTES = 32;
/** The biggest file a person may send: 25 MB, as in the plaintext conversations. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export const FILE_BUCKET_CHUNKS = [
  1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 20, 24, 28, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448,
] as const;

const MAGIC = utf8("TCF1");
const PREFIX_BYTES = 7;

export class FileIntegrityError extends Error {
  constructor(message = "The file was changed after it was sent, or is not the one this message names") {
    super(message);
    this.name = "FileIntegrityError";
  }
}
export class FileTooLargeError extends Error {
  constructor() {
    super(`A file is at most ${MAX_FILE_BYTES} bytes`);
    this.name = "FileTooLargeError";
  }
}

/** The stored size of a file of `chunks` chunks. */
export const encryptedSize = (chunks: number) => FILE_HEADER_BYTES + chunks * (FILE_CHUNK_BYTES + FILE_TAG_BYTES);

/** The number of chunks a file of `size` bytes is padded to: the smallest bucket that holds it. */
export function bucketFor(size: number): number {
  const needed = Math.max(1, Math.ceil(size / FILE_CHUNK_BYTES));
  const chunks = FILE_BUCKET_CHUNKS.find((c) => c >= needed);
  if (!chunks) throw new FileTooLargeError();
  return chunks;
}

const bucketOfStored = (stored: number): number | null => FILE_BUCKET_CHUNKS.find((c) => encryptedSize(c) === stored) ?? null;

async function importKey(key: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
  if (key.length !== FILE_KEY_BYTES) throw new FileIntegrityError("A file key is 32 bytes");
  return crypto.subtle.importKey("raw", key as BufferSource, { name: "AES-GCM" }, false, [usage]);
}

function chunkParams(header: Uint8Array, index: number, last: boolean): { iv: Uint8Array; additionalData: Uint8Array } {
  const counter = u32(index);
  const flag = Uint8Array.of(last ? 1 : 0);
  return { iv: concat(header.subarray(8, 8 + PREFIX_BYTES), counter, flag), additionalData: concat(header, counter, flag) };
}

/** Seals a file under a new random key. Answers the bytes to upload and the key, which goes into the message and nowhere else. */
export async function encryptFile(data: Uint8Array): Promise<{ ciphertext: Uint8Array; key: Uint8Array }> {
  if (data.length > MAX_FILE_BYTES) throw new FileTooLargeError();
  const chunks = bucketFor(data.length);
  const key = crypto.getRandomValues(new Uint8Array(FILE_KEY_BYTES));
  const cryptoKey = await importKey(key, "encrypt");
  const header = new Uint8Array(FILE_HEADER_BYTES);
  header.set(MAGIC, 0);
  header.set(u32(FILE_CHUNK_BYTES), 4);
  crypto.getRandomValues(header.subarray(8, 8 + PREFIX_BYTES));
  const out = new Uint8Array(encryptedSize(chunks));
  out.set(header, 0);
  for (let i = 0; i < chunks; i++) {
    // The last chunk of the data may be short: it is padded with zeros to the chunk size, like every chunk after it
    const chunk = new Uint8Array(FILE_CHUNK_BYTES);
    chunk.set(data.subarray(i * FILE_CHUNK_BYTES, (i + 1) * FILE_CHUNK_BYTES));
    const { iv, additionalData } = chunkParams(header, i, i === chunks - 1);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: additionalData as BufferSource }, cryptoKey, chunk as BufferSource));
    out.set(sealed, FILE_HEADER_BYTES + i * (FILE_CHUNK_BYTES + FILE_TAG_BYTES));
  }
  return { ciphertext: out, key };
}

/**
 * Opens a file made by `encryptFile` and cuts it to `size`, the real length from the message. Any change (a flipped bit in a chunk
 * or the header, chunks moved or dropped, a file cut short or lengthened, another file's bytes) throws `FileIntegrityError`.
 */
export async function decryptFile(ciphertext: Uint8Array, key: Uint8Array, size: number): Promise<Uint8Array> {
  const chunks = bucketOfStored(ciphertext.length);
  if (chunks === null) throw new FileIntegrityError("The stored file is not one of the sizes a file is padded to");
  const header = ciphertext.subarray(0, FILE_HEADER_BYTES);
  for (let i = 0; i < MAGIC.length; i++) if (header[i] !== MAGIC[i]) throw new FileIntegrityError("This is not an encrypted file of this app");
  if (readU32(header.subarray(4, 8)) !== FILE_CHUNK_BYTES) throw new FileIntegrityError("An unknown chunk size");
  if (!Number.isInteger(size) || size < 0 || size > chunks * FILE_CHUNK_BYTES || bucketFor(size) !== chunks) throw new FileIntegrityError("The size in the message is not the file's");
  const cryptoKey = await importKey(key, "decrypt");
  const out = new Uint8Array(chunks * FILE_CHUNK_BYTES);
  for (let i = 0; i < chunks; i++) {
    const { iv, additionalData } = chunkParams(header, i, i === chunks - 1);
    const start = FILE_HEADER_BYTES + i * (FILE_CHUNK_BYTES + FILE_TAG_BYTES);
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: additionalData as BufferSource }, cryptoKey, ciphertext.subarray(start, start + FILE_CHUNK_BYTES + FILE_TAG_BYTES) as BufferSource);
    } catch {
      throw new FileIntegrityError();
    }
    out.set(new Uint8Array(plain), i * FILE_CHUNK_BYTES);
  }
  return out.slice(0, size);
}
