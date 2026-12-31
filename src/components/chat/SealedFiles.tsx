"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { AttachmentWire } from "@/lib/attachments";
import type { SealedChannels } from "./sealed";

/**
 * Where the bytes of a file come from. What the server holds is ciphertext, so the device fetches and opens it (`openFile`) and gives
 * the page an object URL; the provider is mounted by the chat of a channel.
 */
const OpenFile = createContext<SealedChannels["openFile"] | null>(null);

export function SealedFilesProvider({ openFile, children }: { openFile: SealedChannels["openFile"]; children: ReactNode }) {
  return <OpenFile.Provider value={openFile}>{children}</OpenFile.Provider>;
}

/** The file's address for an `<img>`, once the device has opened it. A file that no device here can open counts as failed. */
export function useAttachmentSource(attachment: AttachmentWire): { src: string | null; failed: boolean } {
  const open = useContext(OpenFile);
  const sealed = attachment.sealed;
  const [opened, setOpened] = useState<{ key: string; url: string | null; failed: boolean } | null>(null);
  const key = sealed && open ? `${sealed.messageId}:${sealed.index}` : null;
  useEffect(() => {
    if (!sealed || !open || !key) return;
    let live = true;
    open(sealed.messageId, sealed.index).then(
      (file) => live && setOpened({ key, url: file.url, failed: false }),
      () => live && setOpened({ key, url: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [open, sealed, key]);
  if (!key) return { src: null, failed: true };
  const mine = opened?.key === key ? opened : null;
  return { src: mine?.url ?? null, failed: mine?.failed ?? false };
}

/** Opens an encrypted file on click and saves it, for a file that is no picture: null where no device is at hand. */
export function useOpenSealedFile(): SealedChannels["openFile"] | null {
  return useContext(OpenFile);
}
