"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import { fetchWithReverification } from "@/lib/reverify-client";
import { useServerName } from "@/components/chat/SealedNames";

interface ServerDangerZoneProps {
  serverId: string;
  serverName: string;
  /** The server is on end-to-end encryption: its name is the opened one, or a placeholder nobody can type. */
  sealed?: boolean;
}

/**
 * Deleting a server, behind typing its name exactly. The server checks that the caller is the owner, too. A sealed server asks for
 * its opened name; while this device cannot open it, it asks for one word (`deleteWord`), since the placeholder is no name to type.
 */
export default function ServerDangerZone({ serverId, serverName, sealed = false }: ServerDangerZoneProps) {
  const router = useRouter();
  const { lang, t, err } = useI18n();
  const s = t.serverSettings;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useServerName(serverName, sealed);
  const target = shown.locked ? s.deleteWord : shown.name;
  const matches = typed === target;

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
        {s.deleteConfirmLabel(target)}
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
