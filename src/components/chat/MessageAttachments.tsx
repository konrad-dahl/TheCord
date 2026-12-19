"use client";

import { useState, type MouseEvent } from "react";
import { useAttachmentSource, useOpenSealedFile } from "./SealedFiles";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { attachmentUrl, formatBytes, isImageAttachment, splitName, type AttachmentWire } from "@/lib/attachments";

/**
 * The files on one message. Pictures (png, jpeg, gif and webp, as the server found them from the bytes) are thumbnails
 * in frames of a fixed size, so the list does not move when a picture arrives; a click opens the viewer. Every other
 * file is a row with its name, its size and a download link. A picture that cannot be loaded becomes such a row.
 */
export default function MessageAttachments({
  attachments,
  onOpenImage,
}: {
  attachments: readonly AttachmentWire[];
  /** The viewer is opened by the list, which knows the message; the button that was pressed gets the focus back. */
  onOpenImage: (imageId: string, opener: HTMLElement) => void;
}) {
  const images = attachments.filter(isImageAttachment);
  const files = attachments.filter((file) => !isImageAttachment(file));

  return (
    <div className="message-attachments">
      {images.length > 0 && (
        <div className={`attachment-images${images.length > 1 ? " is-grid" : ""}`}>
          {images.map((image) => (
            <ImageThumb key={image.id} image={image} onOpen={(opener) => onOpenImage(image.id, opener)} />
          ))}
        </div>
      )}
      {files.map((file) => (
        <FileRow key={file.id} file={file} />
      ))}
    </div>
  );
}

function ImageThumb({ image, onOpen }: { image: AttachmentWire; onOpen: (opener: HTMLElement) => void }) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  const source = useAttachmentSource(image);
  if (failed || source.failed) return <FileRow file={image} />;

  return (
    <button type="button" className="attachment-thumb" onClick={(e) => onOpen(e.currentTarget)} aria-label={t.chat.openImage(image.name)} title={image.name}>
      {/* The bytes come from the attachments route, which asks who may read them; nothing here for Next's image loader to do */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={source.src ?? undefined} alt={image.name} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />
    </button>
  );
}

/** A file as a row: the name keeps its end (the extension) when it is cut, and the whole row is the download link. */
function FileRow({ file }: { file: AttachmentWire }) {
  const { t } = useI18n();
  const openSealed = useOpenSealedFile();
  const [failed, setFailed] = useState(false);
  const name = splitName(file.name);
  const size = formatBytes(file.size);
  // A file of an encrypted channel is opened on this device when it is asked for, and saved from an object URL
  const sealedDownload = file.sealed && openSealed ? { messageId: file.sealed.messageId, index: file.sealed.index, open: openSealed } : null;
  const props = sealedDownload
    ? {
        href: "#",
        onClick: (event: MouseEvent<HTMLAnchorElement>) => {
          event.preventDefault();
          sealedDownload.open(sealedDownload.messageId, sealedDownload.index).then(
            (opened) => {
              const link = document.createElement("a");
              link.href = opened.url;
              link.download = file.name;
              link.click();
              setFailed(false);
            },
            () => setFailed(true),
          );
        },
      }
    : { href: attachmentUrl(file.id, true), download: file.name };
  return (
    <a className="attachment-file" {...props} aria-label={t.chat.downloadFile(file.name, size)} title={file.name} data-sealed={sealedDownload ? "" : undefined} data-failed={failed ? "" : undefined}>
      <span className="attachment-file-icon" aria-hidden="true">
        <Icon name="file" size={20} />
      </span>
      <span className="attachment-file-text">
        <span className="file-name">
          <span className="file-name-start">{name.start}</span>
          {name.end && <span className="file-name-end">{name.end}</span>}
        </span>
        <span className="attachment-file-size">{size}</span>
        {failed && (
          <span className="attachment-file-size" role="alert">
            {t.sealedChannels.fileFailed}
          </span>
        )}
      </span>
      <span className="attachment-file-action" aria-hidden="true">
        <Icon name="download" size={18} />
      </span>
    </a>
  );
}
