"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import { fetchWithReverification } from "@/lib/reverify-client";

interface ServerDangerZoneProps {
  serverId: string;
  serverName: string;
}

/** Deleting a server, behind typing its name exactly. The server checks that the caller is the owner, too. */
export default function ServerDangerZone({ serverId, serverName }: ServerDangerZoneProps) {
  const router = useRouter();
  const { lang, t, err } = useI18n();
  const s = t.serverSettings;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = typed === serverName;

  const remove = async (event: FormEvent) => {
    event.preventDefault();
    if (!matches) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetchWithReverification(`/api/servers/${serverId}`, { method: "DELETE", credentials: "include" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ? err(data.error) : s.deleteFailed);
        setBusy(false);
        return;
      }
      router.push(pathTo(lang, "servers"));
      router.refresh();
    } catch {
      setError(s.deleteFailed);
      setBusy(false);
    }
  };

  return (
    <form className="danger-panel server-danger" onSubmit={remove}>
      <p className="danger-panel-title">
        <Icon name="warning" size={18} /> {s.deleteTitle}
      </p>
      <p className="settings-lead">{s.deleteLead}</p>
      <label className="settings-subheading" htmlFor="server-delete-confirm">
        {s.deleteConfirmLabel(serverName)}
      </label>
      <input
        id="server-delete-confirm"
        className="server-name-input"
        type="text"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      <div className="picture-control-actions">
        <button type="submit" className="btn btn-danger btn-sm" disabled={busy || !matches}>
          {busy ? s.deleting : s.deleteServer}
        </button>
      </div>
      <p className={error ? "inline-error" : undefined} role={error ? "alert" : undefined}>
        {error}
      </p>
    </form>
  );
}
