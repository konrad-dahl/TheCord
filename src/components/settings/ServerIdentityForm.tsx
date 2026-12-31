"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import PictureControl from "@/components/settings/PictureControl";
import { useI18n } from "@/i18n/I18nProvider";
import { useServerName } from "@/components/chat/SealedNames";
import { SERVER_DESCRIPTION_MAX } from "@/lib/pictures";
import { characterCount } from "@/lib/validations/plain-text";

interface ServerIdentityFormProps {
  serverId: string;
  serverName: string;
  /** The server is on end-to-end encryption: the letter of the icon is the opened name's, or none. */
  sealed?: boolean;
  iconId: string | null;
  description: string | null;
}

/** The owner's form for what a server says about itself: its icon (set at once, as a file is chosen) and its description. */
export default function ServerIdentityForm({ serverId, serverName, sealed = false, iconId, description }: ServerIdentityFormProps) {
  const router = useRouter();
  const { t, err } = useI18n();
  const s = t.serverSettings;
  const shown = useServerName(serverName, sealed);
  const [text, setText] = useState(description ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const used = characterCount(text);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (used > SERVER_DESCRIPTION_MAX) return setMessage({ kind: "error", text: err("Description must be 240 characters or less") });
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/servers/${serverId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ description: text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: "error", text: data.error ? err(data.error) : s.descriptionFailed });
        return;
      }
      setText(data.description ?? "");
      setMessage({ kind: "ok", text: s.descriptionSaved });
      router.refresh();
    } catch {
      setMessage({ kind: "error", text: s.descriptionFailed });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="server-identity">
      <div className="server-identity-icon">
        <h3 className="settings-subheading">{s.iconLabel}</h3>
        <PictureControl tintId={serverId} name={shown.locked ? "" : shown.name} pictureId={iconId} endpoint={`/api/servers/${serverId}/icon`} field="iconId" />
      </div>

      <form className="server-identity-description" onSubmit={save}>
        <label className="settings-subheading" htmlFor="server-description">
          {s.descriptionLabel}
        </label>
        <textarea
          id="server-description"
          className="server-description-input"
          rows={3}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={s.descriptionPlaceholder}
          aria-describedby="server-description-count"
          autoComplete="off"
        />
        <p id="server-description-count" className={`picture-control-hint${used > SERVER_DESCRIPTION_MAX ? " is-over" : ""}`}>
          {s.descriptionCount(used, SERVER_DESCRIPTION_MAX)}
        </p>
        <div className="picture-control-actions">
          <button type="submit" className="btn btn-sm" disabled={busy || used > SERVER_DESCRIPTION_MAX}>
            {busy ? s.savingDescription : s.saveDescription}
          </button>
        </div>
        <p className={message?.kind === "error" ? "inline-error" : "picture-control-status"} role={message?.kind === "error" ? "alert" : "status"}>
          {message?.text}
        </p>
      </form>
    </div>
  );
}
