"use client";

import { useCallback, useEffect, useRef } from "react";
import { attachmentUrl, type AttachmentWire } from "@/lib/attachments";
import type { FileRef } from "@/lib/e2ee/dm-protocol";
import { isInlineImage, UNKNOWN_TYPE } from "@/lib/file-type";
import { UploadAborted, type Upload } from "./useAttachments";

/**
 * The files of an encrypted chat, the same for a server's channel and a direct conversation: what a message holds as the page draws
 * it, the sealed upload of a picked file, and the opened files of the chat on show. Each workspace hands in its own device calls.
 */

/** A file as the device opened it: an address the browser can show or save (an object URL). */
export interface OpenedFile {
  url: string;
  name: string;
  type: string;
}

/** The files of a message the device has opened, in the shape the list draws. */
export function filesOnMessage(messageId: string, files: readonly { index: number; name: string; type: string; size: number }[]): AttachmentWire[] {
  return files.map((f) => ({ id: `${messageId}:${f.index}`, name: f.name, type: f.type, size: f.size, sealed: { messageId, index: f.index } }));
}

/** What the message names each uploaded file by (its id and its key), as `attach` answered it. */
export function fileRefs(attachments: readonly AttachmentWire[]): FileRef[] {
  return attachments.map((a) => a.sealed?.ref as FileRef).filter(Boolean);
}

/** The words of the server in an error that came through the device, without the request they answered; null for any other error. */
export function serverWords(error: unknown): string | null {
  const { name, message } = (error ?? {}) as { name?: string; message?: string };
  if (name !== "ApiError") return null;
  return /^[A-Z]+ [^:]*: \d{3} (.+)$/.exec(message ?? "")?.[1] ?? null;
}

/**
 * What a person may read of an error: the server's words for a refusal, never the request it answered; null when nothing in it was
 * written for a reader (a refusal without words, a lost connection), and the caller says what did not work.
 */
export function shownError(error: unknown): string | null {
  const { name, message } = (error ?? {}) as { name?: string; message?: string };
  if (name === "ApiError") return serverWords(error);
  if (name === "TypeError") return null;
  return error instanceof Error && message ? message : null;
}

/**
 * Hands a picked file to the device, which seals it and uploads the ciphertext (`attach`). A file stopped before the device has it
 * goes nowhere; one stopped while its ciphertext was on the way is deleted from the server as soon as it is there.
 */
export function sealedUpload(file: File, onProgress: (fraction: number) => void, attach: (data: Uint8Array) => Promise<FileRef>): Upload {
  let stopped = false;
  const promise = (async (): Promise<AttachmentWire> => {
    const data = new Uint8Array(await file.arrayBuffer());
    if (stopped) throw new UploadAborted();
    onProgress(0.2);
    const ref = await attach(data).catch((error) => {
      const words = serverWords(error);
      throw words ? new Error(words) : error;
    });
    if (stopped) {
      // It is the person's own upload, and theirs to delete
      void fetch(attachmentUrl(ref.id), { method: "DELETE", credentials: "include" }).catch(() => undefined);
      throw new UploadAborted();
    }
    onProgress(1);
    return { id: ref.id, name: ref.name, type: ref.type, size: ref.size, sealed: { messageId: "", index: -1, ref } };
  })();
  return {
    promise,
    abort: () => {
      stopped = true;
    },
  };
}

/**
 * The files opened while this chat is on show, each fetched and opened once. `download` answers the opened bytes. The addresses are
 * given back when the chat goes; a file that failed is tried again the next time it is asked for.
 */
export function useOpenedFiles(
  download: (messageId: string, index: number) => Promise<{ name: string; type: string; data: Uint8Array }>,
): (messageId: string, index: number) => Promise<OpenedFile> {
  const urls = useRef(new Map<string, Promise<OpenedFile>>());
  useEffect(() => {
    const held = urls.current;
    return () => {
      for (const opened of held.values()) void opened.then((file) => URL.revokeObjectURL(file.url), () => undefined);
      held.clear();
    };
  }, []);
  return useCallback(
    (messageId, index) => {
      const key = `${messageId}:${index}`;
      const held = urls.current.get(key);
      if (held) return held;
      const opened = download(messageId, index).then((file) => {
        // What the sender called the type is shown only as a picture it really is; every other file is a plain download
        const type = isInlineImage(file.type) ? file.type : UNKNOWN_TYPE;
        return { url: URL.createObjectURL(new Blob([file.data as BlobPart], { type })), name: file.name, type };
      });
      opened.catch(() => urls.current.delete(key));
      urls.current.set(key, opened);
      return opened;
    },
    [download],
  );
}
