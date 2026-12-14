import type { AttachmentWire } from "@/lib/attachments";

/** An upload in flight: what it will answer, and the way to stop it. */
export interface Upload {
  promise: Promise<AttachmentWire>;
  abort: () => void;
}

/** The error of an upload that was stopped on purpose. */
export class UploadAborted extends Error {
  constructor() {
    super("Upload aborted");
    this.name = "UploadAborted";
  }
}

/**
 * Send one file to an attachments route (`.../attachments`). The body is the file itself and the name goes in the
 * address, which is what lets the server count the bytes as they arrive and stop at the limit. It goes through
 * XMLHttpRequest because `fetch` cannot report how far an upload has come. The type the browser holds for the file is
 * not sent as the body's type: the server finds the type from the bytes.
 *
 * `onProgress` gets a fraction from 0 to 1. The promise rejects with the server's own error text (the dictionary
 * translates it), with `UploadAborted` after `abort`, and with a plain message when the network fails.
 */
export function uploadFile(url: string, file: File, onProgress: (fraction: number) => void): Upload {
  const request = new XMLHttpRequest();
  const promise = new Promise<AttachmentWire>((resolve, reject) => {
    request.open("POST", `${url}?name=${encodeURIComponent(file.name)}`);
    request.withCredentials = true;
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onload = () => {
      let data: { attachment?: AttachmentWire; error?: string } = {};
      try {
        data = JSON.parse(request.responseText);
      } catch {
        // An answer that is not JSON (a proxy's error page) is a failure like any other
      }
      if (request.status === 201 && data.attachment) {
        onProgress(1);
        resolve(data.attachment);
      } else {
        reject(new Error(data.error ?? "Failed to upload the file"));
      }
    };
    request.onerror = () => reject(new Error("Failed to upload the file"));
    request.onabort = () => reject(new UploadAborted());
    request.send(file);
  });
  return { promise, abort: () => request.abort() };
}
