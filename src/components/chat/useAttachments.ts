"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ENCRYPTED_ONLY, ReadableRefusedError } from "@/lib/encrypted-only";
import { MAX_FILE_BYTES, MAX_FILES_PER_MESSAGE, attachmentUrl, type AttachmentWire } from "@/lib/attachments";
import { uploadFile, UploadAborted, type Upload } from "@/lib/upload-client";

/** A file in the composer: waiting its turn, on its way, uploaded (and ready to be sent), or refused. */
export interface ComposerFile {
  key: string;
  name: string;
  size: number;
  status: "queued" | "uploading" | "done" | "error";
  /** 0 to 1 while uploading. */
  progress: number;
  /** An object URL of the picked file, for a thumbnail of a picture; null for any other file. */
  preview: string | null;
  /** The uploaded file, once it is on the server. */
  attachment?: AttachmentWire;
  /** The server's error text (or one of ours), in English: the dictionary translates it where it is shown. */
  error?: string;
}

/** Pictures the browser can draw a thumbnail of before the server has said what the file is. */
const PREVIEWABLE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const FILE_TOO_LARGE = "The file is larger than 25 MB";
export const TOO_MANY_FILES = `A message holds at most ${MAX_FILES_PER_MESSAGE} files`;

/**
 * The files of one composer. Picked files go to the server one after another (one upload at a time keeps a small
 * server from holding several large bodies at once) and each has its own progress and its own error. A file is ready
 * once it is uploaded; the composer sends the ready files' ids with the message and then `clear`s, which drops the list
 * without touching the server (the message has the files now). Taking a file out of the list stops its upload or, when it
 * was uploaded, deletes it from the server. Leaving the composer does the same for everything not sent.
 */
export function useAttachments(attachmentsPath: string, send?: (file: File, onProgress: (fraction: number) => void) => Upload) {
  const [items, setItems] = useState<ComposerFile[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const files = useRef(new Map<string, File>());
  const running = useRef<{ key: string; upload: Upload } | null>(null);
  const latest = useRef({ items, attachmentsPath });
  useEffect(() => {
    latest.current = { items, attachmentsPath };
  });
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });

  const settle = useCallback((key: string, change: Partial<ComposerFile>) => {
    setItems((previous) => previous.map((item) => (item.key === key ? { ...item, ...change } : item)));
  }, []);

  // The next waiting file starts when nothing is on its way. It reacts to the list changing: an upload finishing, a
  // file added or one removed, so nothing asks again on a timer.
  useEffect(() => {
    if (running.current) return;
    const next = items.find((item) => item.status === "queued");
    const file = next && files.current.get(next.key);
    if (!next || !file) return;

    // An encrypted channel hands its own way to send (the file is sealed on the device first); every other composer posts the file as it is
    const onProgress = (progress: number) => settle(next.key, { progress });
    const refused = (): Upload => ({ promise: Promise.reject(new ReadableRefusedError()), abort: () => undefined });
    const upload = sendRef.current ? sendRef.current(file, onProgress) : ENCRYPTED_ONLY ? refused() : uploadFile(latest.current.attachmentsPath, file, onProgress);
    running.current = { key: next.key, upload };
    // The state is set from the effect only to show that the file started; the upload itself is the external system
    settle(next.key, { status: "uploading", progress: 0 });
    upload.promise
      .then((attachment) => settle(next.key, { status: "done", progress: 1, attachment }))
      .catch((error: unknown) => {
        if (error instanceof UploadAborted) return;
        settle(next.key, { status: "error", error: error instanceof Error ? error.message : "Failed to upload the file" });
      })
      .finally(() => {
        running.current = null;
        // Wake the effect for the next file: the list has not changed if the file was removed while it ran
        setItems((previous) => [...previous]);
      });
  }, [items, settle]);

  /** Add picked files. A file over the limit is shown as refused; files past the fifth are not taken. */
  const add = useCallback((picked: File[]) => {
    let room = MAX_FILES_PER_MESSAGE - latest.current.items.filter((item) => item.status !== "error").length;
    let overflow = false;
    const added: ComposerFile[] = [];
    for (const file of picked) {
      const key = crypto.randomUUID();
      if (file.size > MAX_FILE_BYTES) {
        added.push({ key, name: file.name, size: file.size, status: "error", progress: 0, preview: null, error: FILE_TOO_LARGE });
        continue;
      }
      if (room <= 0) {
        overflow = true;
        continue;
      }
      room--;
      files.current.set(key, file);
      added.push({
        key,
        name: file.name,
        size: file.size,
        status: "queued",
        progress: 0,
        preview: PREVIEWABLE.has(file.type) ? URL.createObjectURL(file) : null,
      });
    }
    setNotice(overflow ? TOO_MANY_FILES : null);
    if (added.length > 0) setItems((previous) => [...previous, ...added]);
  }, []);

  /** Take a file out: stop it if it is on its way, delete it from the server if it got there. */
  const remove = useCallback((key: string) => {
    const item = latest.current.items.find((candidate) => candidate.key === key);
    if (!item) return;
    if (running.current?.key === key) running.current.upload.abort();
    if (item.attachment) void discard(item.attachment.id);
    if (item.preview) URL.revokeObjectURL(item.preview);
    files.current.delete(key);
    setNotice(null);
    setItems((previous) => previous.filter((candidate) => candidate.key !== key));
  }, []);

  /** Drop the list after the message was sent: the files are on the message, so the server is left alone. */
  const clear = useCallback(() => {
    for (const item of latest.current.items) if (item.preview) URL.revokeObjectURL(item.preview);
    files.current.clear();
    setNotice(null);
    setItems([]);
  }, []);

  // Leaving the composer (another channel, another page) drops what was not sent, here and on the server
  useEffect(() => {
    const held = files.current;
    return () => {
      running.current?.upload.abort();
      for (const item of latest.current.items) {
        if (item.attachment) void discard(item.attachment.id);
        if (item.preview) URL.revokeObjectURL(item.preview);
      }
      held.clear();
    };
  }, []);

  const attachments = items.flatMap((item) => (item.status === "done" && item.attachment ? [item.attachment] : []));
  return {
    items,
    notice,
    /** The uploaded files, in the order they were picked. */
    attachments,
    /** Something is queued or on its way: the message cannot be sent yet. */
    busy: items.some((item) => item.status === "queued" || item.status === "uploading"),
    /** Files that count towards the limit of five. */
    taken: items.filter((item) => item.status !== "error").length,
    add,
    remove,
    clear,
  };
}

/** Delete an uploaded file that was never sent. A failure costs nothing: the server removes it after a day. */
async function discard(id: string): Promise<void> {
  try {
    await fetch(attachmentUrl(id), { method: "DELETE", credentials: "include", keepalive: true });
  } catch {
    // The next upload's sweep removes it
  }
}
