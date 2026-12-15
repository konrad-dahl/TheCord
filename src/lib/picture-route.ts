import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { sniffType } from "@/lib/file-type";
import { isPictureType, MAX_PICTURE_BYTES, PICTURE_EMPTY, PICTURE_TOO_LARGE, PICTURE_WRONG_TYPE } from "@/lib/pictures";
import { EmptyUploadError, removeStoredFiles, storeUpload, UploadTooLargeError } from "@/lib/uploads";

/** A picture that is stored and has passed the type check; the caller puts its id on the row that owns it. */
export interface ReceivedPicture {
  id: string;
  contentType: string;
  size: number;
}

/**
 * The part of a picture upload the profile route and the server icon route share, once each has checked that the person
 * may change that picture. The request body is the picture itself, not a form, as for the files on messages
 * (src/lib/upload-route.ts): a declared Content-Length over 2 MB is answered 413 without reading a byte, and a body
 * that is longer than it declared, or declared nothing (chunked), is counted as it is written to disk and stops at the
 * limit. The type is found from the first bytes, and the type the client sent is never read: anything that is not a
 * png, jpeg, gif or webp (SVG and HTML included) is removed again and refused with 415.
 *
 * @returns the stored picture, or the response to send
 */
export async function receivePicture(req: NextRequest): Promise<ReceivedPicture | NextResponse> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_PICTURE_BYTES) {
    return NextResponse.json({ error: PICTURE_TOO_LARGE }, { status: 413 });
  }
  if (!req.body) {
    return NextResponse.json({ error: PICTURE_EMPTY }, { status: 400 });
  }

  const id = randomUUID();
  let stored: { size: number; head: Uint8Array };
  try {
    stored = await storeUpload(req.body, id, MAX_PICTURE_BYTES);
  } catch (error) {
    if (error instanceof UploadTooLargeError) return NextResponse.json({ error: PICTURE_TOO_LARGE }, { status: 413 });
    if (error instanceof EmptyUploadError) return NextResponse.json({ error: PICTURE_EMPTY }, { status: 400 });
    throw error;
  }

  const contentType = sniffType(stored.head);
  if (!isPictureType(contentType)) {
    await removeStoredFiles([id]);
    return NextResponse.json({ error: PICTURE_WRONG_TYPE }, { status: 415 });
  }
  return { id, contentType, size: stored.size };
}
