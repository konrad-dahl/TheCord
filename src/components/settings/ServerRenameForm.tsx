"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { rememberServerName, useServerName } from "@/components/chat/SealedNames";
import { useE2ee } from "@/components/e2ee/E2eeProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { ENCRYPTED_ONLY } from "@/lib/encrypted-only";
import { readyToName } from "@/lib/server-names";
import { SERVER_NAME_MAX, serverNameSchema } from "@/lib/validations/server";

interface ServerRenameFormProps {
  serverId: string;
  serverName: string;
  /**
   * The server is on end-to-end encryption: the name shown is the one this device opened (`SealedSettingsName` holds it), and the
   * new one is sealed here before it is sent. Only the page that runs the encryption can draw the form for such a server.
   */
  sealed?: boolean;
  /**
   * Given by the page that runs the encryption for a server that is said to have a readable name: asks this device whether it has opened
   * a sealed one. Unless the answer is no, nothing is sent.
   */
  wasSealed?: () => Promise<boolean>;
}

/**
 * The owner's form for a server's name. The server cleans and checks a plain name, and the answer is what gets shown. A sealed
 * name it cannot read, so that one is cleaned and checked here, the same way.
 */
export default function ServerRenameForm({ serverId, serverName, sealed = false, wasSealed }: ServerRenameFormProps) {
  const router = useRouter();
  const { t, err } = useI18n();
  const s = t.serverSettings;
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  const opened = useServerName(serverName, sealed);
  // What is typed, and what this form has saved; until there is either, the server's own name (opened on the device when sealed)
  const [typed, setName] = useState<string | null>(null);
  const [savedHere, setSaved] = useState<string | null>(null);
  const saved = savedHere ?? (!sealed ? serverName : opened.locked ? "" : opened.name);
  const name = typed ?? saved;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  /** The name sealed under the newest key: the device takes it, replaces it first if someone has left since it was made, and makes one if it was lost. */
  const seal = async (value: string): Promise<string> => {
    if (!client || client.state !== "ready") throw new Error("The device is not ready");
    const group = await client.channels.open(serverId);
    if (!group.groupId || !group.joined) throw new Error("This device is not in the server's group");
    await readyToName({ serverId, groupId: group.groupId, names: client.names });
    return client.names.seal(serverId, "server", serverId, value);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setMessage(null);
    let value = name;
    if (sealed) {
      const checked = serverNameSchema.safeParse(name);
      if (!checked.success) return setMessage({ kind: "error", text: err(checked.error.issues[0].message) });
      value = checked.data;
    }
    setBusy(true);
    try {
      let change: { name: string } | { sealedName: string } = { name: value };
      if (!sealed && ENCRYPTED_ONLY) {
        const before = wasSealed ? await wasSealed().catch(() => null) : null;
        if (before !== false) return setMessage({ kind: "error", text: before ? t.sealedChannels.nameNoLongerSealed : t.sealedChannels.nameNotChecked });
      }
      if (sealed) {
        const sealedName = await seal(value).catch(() => null);
        if (!sealedName) return setMessage({ kind: "error", text: t.sealedChannels.cannotSealName });
        change = { sealedName };
      }
      const res = await fetch(`/api/servers/${serverId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(change),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: "error", text: data.error ? err(data.error) : s.renameFailed });
        return;
      }
      // A sealed server's answer carries no plain name: what was sealed is what it is called now
      if (sealed) rememberServerName(serverId, data.nameSealed, value);
      setName(null);
      setSaved(sealed ? value : data.name);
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
        aria-describedby={!sealed && ENCRYPTED_ONLY ? "server-name-note" : undefined}
      />
      {!sealed && ENCRYPTED_ONLY && (
        <p className="channel-hint" id="server-name-note">
          {t.sealedChannels.nameReadable}
        </p>
      )}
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
