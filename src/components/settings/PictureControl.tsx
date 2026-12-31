"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Avatar from "@/components/Avatar";
import { useI18n } from "@/i18n/I18nProvider";
import { isPictureType, MAX_PICTURE_BYTES, PICTURE_ACCEPT } from "@/lib/pictures";

interface PictureControlProps {
  /** The id of the person or the server: the colour behind the letter. */
  tintId: string;
  /** The name the letter fallback is taken from. */
  name: string;
  /** The picture the person or server has now, or null. */
  pictureId: string | null;
  /** `PUT` takes the picture as the body and `DELETE` takes it away: `/api/user/avatar` or `/api/servers/[id]/icon`. */
  endpoint: string;
  /** The field the answer holds the new id in: `avatarId` or `iconId`. */
  field: "avatarId" | "iconId";
}

/**
 * Set or remove one picture: a profile picture or a server icon. The file is checked here for size and type so a wrong
 * file is told at once, and the server checks again from the bytes, which is the check that counts. The picture goes up
 * as the body of the request, as it is, with no form.
 */
export default function PictureControl({ tintId, name, pictureId, endpoint, field }: PictureControlProps) {
  const router = useRouter();
  const { t, err } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState(pictureId);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const send = async (method: "PUT" | "DELETE", body?: File) => {
    setBusy(method === "PUT" ? "upload" : "remove");
    setMessage(null);
    try {
      const res = await fetch(endpoint, { method, credentials: "include", body, headers: body ? { "Content-Type": body.type || "application/octet-stream" } : undefined });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: "error", text: data.error ? err(data.error) : method === "PUT" ? t.pictures.failed : t.pictures.removeFailed });
        return;
      }
      setCurrent(data[field] ?? null);
      setMessage({ kind: "ok", text: method === "PUT" ? t.pictures.saved : t.pictures.removed });
      // The page above (the header, the lists) reads the picture on the server
      router.refresh();
    } catch {
      setMessage({ kind: "error", text: method === "PUT" ? t.pictures.failed : t.pictures.removeFailed });
    } finally {
      setBusy(null);
    }
  };

  const onPick = (file: File | undefined) => {
    if (inputRef.current) inputRef.current.value = "";
    if (!file) return;
    if (file.size > MAX_PICTURE_BYTES) return setMessage({ kind: "error", text: t.pictures.tooLarge });
    if (!isPictureType(file.type)) return setMessage({ kind: "error", text: t.pictures.wrongType });
    void send("PUT", file);
  };

  return (
    <div className="picture-control">
      <div className="picture-control-preview" role="img" aria-label={current ? t.pictures.previewLabel(name) : t.pictures.none}>
        <Avatar className="avatar avatar-xl" name={name} tintId={tintId} pictureId={current} />
      </div>
      <div className="picture-control-body">
        <div className="picture-control-actions">
          <input ref={inputRef} type="file" accept={PICTURE_ACCEPT} hidden onChange={(event) => onPick(event.target.files?.[0])} />
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => inputRef.current?.click()}>
            {busy === "upload" ? t.pictures.uploading : current ? t.pictures.change : t.pictures.choose}
          </button>
          {current && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void send("DELETE")}>
              {busy === "remove" ? t.pictures.removing : t.pictures.remove}
            </button>
          )}
        </div>
        <p className="picture-control-hint">{t.pictures.hint}</p>
        <p className={message?.kind === "error" ? "inline-error" : "picture-control-status"} role={message?.kind === "error" ? "alert" : "status"}>
          {message?.text}
        </p>
      </div>
    </div>
  );
}
