"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { SERVER_NAME_MAX } from "@/lib/validations/server";

interface ServerRenameFormProps {
  serverId: string;
  serverName: string;
}

/** The owner's form for a server's name. The server cleans and checks it; the answer is what gets shown. */
export default function ServerRenameForm({ serverId, serverName }: ServerRenameFormProps) {
  const router = useRouter();
  const { t, err } = useI18n();
  const s = t.serverSettings;
  const [name, setName] = useState(serverName);
  const [saved, setSaved] = useState(serverName);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/servers/${serverId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: "error", text: data.error ? err(data.error) : s.renameFailed });
        return;
      }
      setName(data.name);
      setSaved(data.name);
      setMessage({ kind: "ok", text: s.renamed });
      router.refresh();
    } catch {
      setMessage({ kind: "error", text: s.renameFailed });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="server-rename" onSubmit={save}>
      <label className="settings-subheading" htmlFor="server-name">
        {s.nameLabel}
      </label>
      <input
        id="server-name"
        className="server-name-input"
        type="text"
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={SERVER_NAME_MAX * 2}
        autoComplete="off"
        required
      />
      <div className="picture-control-actions">
        <button type="submit" className="btn btn-sm" disabled={busy || name.trim() === "" || name === saved}>
          {busy ? s.renaming : s.rename}
        </button>
      </div>
      <p className={message?.kind === "error" ? "inline-error" : "picture-control-status"} role={message?.kind === "error" ? "alert" : "status"}>
        {message?.text}
      </p>
    </form>
  );
}
