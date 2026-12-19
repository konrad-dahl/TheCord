"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { attachmentUrl, type AttachmentWire } from "@/lib/attachments";
import type { SealedChannels } from "./sealed";

/**
 * Where the bytes of a file come from. A file of an ordinary message is fetched from the attachments route by its address. A file
 * of an end-to-end encrypted channel is ciphertext on the server, so the device fetches and opens it (`openFile`) and gives the
 * page an object URL; the provider is mounted by the chat only when the channel is encrypted, so everywhere else this is the
 * address it always was.
 */
const OpenFile = createContext<SealedChannels["openFile"] | null>(null);

export function SealedFilesProvider({ openFile, children }: { openFile: SealedChannels["openFile"]; children: ReactNode }) {
  return <OpenFile.Provider value={openFile}>{children}</OpenFile.Provider>;
}

/** The file's address for an `<img>` or a link: at once for an ordinary file, after the device opened it for an encrypted one. */
export function useAttachmentSource(attachment: AttachmentWire, download = false): { src: string | null; failed: boolean } {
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
  if (!sealed || !open) return { src: attachmentUrl(attachment.id, download), failed: false };
  const mine = opened?.key === key ? opened : null;
  return { src: mine?.url ?? null, failed: mine?.failed ?? false };
}

/** Opens an encrypted file on click and saves it, for a file that is no picture: null where the chat is not encrypted. */
export function useOpenSealedFile(): SealedChannels["openFile"] | null {
  return useContext(OpenFile);
}
