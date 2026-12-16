"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";
import type { CutoverStatus, LegacyCounts } from "@/lib/legacy-cutover";
import type { SwitchNames } from "@/lib/sealed-names";

interface ServerEncryptionPanelProps {
  serverId: string;
  status: CutoverStatus;
  /** What a deletion would remove, counted when the page was made. */
  legacy: LegacyCounts;
  backupWindowDays: number;
  /**
   * Seals the server's name and its channels' names on this device (`ServerNames.switchNames`, src/lib/e2ee/names.ts). Only a page
   * that runs the encryption in the browser has one; a page without it cannot switch the server, because the names would have to be
   * sent in plain text for the server to seal them, which is what the switch is there to end.
   */
  sealNames?: () => Promise<SwitchNames>;
}

/** A size in bytes the way a person reads it. */
function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/**
 * The owner's two acts for the cut-over of a server to end-to-end encryption (POST /api/servers/[id]/e2ee/switch and .../purge).
 * Before the switch the panel says what it does and what will disappear, with the counts the page was made with, and the
 * button stays off until the owner has ticked that they understood. After the switch it says the earlier messages are frozen and
 * offers the deletion with the same confirmation; after the deletion it says when the backups roll over.
 */
export default function ServerEncryptionPanel({ serverId, status, legacy, backupWindowDays, sealNames }: ServerEncryptionPanelProps) {
  const router = useRouter();
  const { t, err } = useI18n();
  const e = t.encryption;
  const checkId = useId();
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const when = (iso: string) => new Date(iso).toLocaleString(t.dateLocale, { day: "numeric", month: "short", year: "numeric" });

  const act = async (path: "switch" | "purge", failed: string) => {
    setBusy(true);
    setError(null);
    try {
      const names = path === "switch" ? await sealNames?.() : undefined;
      const res = await fetchWithReverification(`/api/servers/${serverId}/e2ee/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ acknowledged: true, ...(names && { names }) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? err(data.error) : failed);
        setBusy(false);
        return;
      }
      setUnderstood(false);
      router.refresh();
      setBusy(false);
    } catch {
      setError(failed);
      setBusy(false);
    }
  };

  const disappears = (
    <div className="encryption-disappears">
      <h3 className="settings-subheading">{e.disappearTitle}</h3>
      <p className="settings-lead">{e.counts(legacy.messages, legacy.files, sizeText(legacy.fileBytes))}</p>
      <p className="settings-lead">{e.countsExtra(legacy.editTrails, legacy.reactions, legacy.reportCopies)}</p>
    </div>
  );

  const confirmation = (label: string, doing: string, failed: string, path: "switch" | "purge") => (
    <div className="encryption-confirm">
      <label htmlFor={checkId} className="encryption-understood">
        <input id={checkId} type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} disabled={busy} /> {e.understood}
      </label>
      <div className="picture-control-actions">
        <button type="button" className="btn btn-danger btn-sm" disabled={!understood || busy || (path === "switch" && !sealNames)} onClick={() => act(path, failed)}>
          {busy ? doing : label}
        </button>
      </div>
      {path === "switch" && !sealNames && <p className="settings-lead">{e.needsEncryptedApp}</p>}
      <p className={error ? "inline-error" : undefined} role={error ? "alert" : undefined}>
        {error}
      </p>
    </div>
  );

  if (!status.frozen) {
    return (
      <div className="server-encryption">
        <p className="settings-lead">{e.lead}</p>
        {disappears}
        <ul className="encryption-list">
          <li>{e.freezeItem}</li>
          <li>{e.purgeItem}</li>
          <li>{e.backupItem(backupWindowDays)}</li>
          <li>{e.noCopyItem}</li>
        </ul>
        {confirmation(e.switchButton, e.switching, e.switchFailed, "switch")}
      </div>
    );
  }

  if (!status.purgedAt) {
    return (
      <div className="server-encryption">
        <p className="settings-lead">{status.enabledAt && e.switchedOn(when(status.enabledAt))}</p>
        <h3 className="settings-subheading">{e.frozenTitle}</h3>
        <p className="settings-lead">{e.frozenLead}</p>
        {disappears}
        <ul className="encryption-list">
          <li>{e.purgeItem}</li>
          <li>{e.backupItem(backupWindowDays)}</li>
        </ul>
        {confirmation(e.purgeButton, e.purging, e.purgeFailed, "purge")}
      </div>
    );
  }

  return (
    <div className="server-encryption">
      <p className="settings-lead">{status.enabledAt && e.switchedOn(when(status.enabledAt))}</p>
      <p className="settings-lead">{e.purgedOn(when(status.purgedAt))}</p>
      <p className="settings-lead">{status.backupsRolled ? e.backupsRolled : status.backupsRollAt && e.backupsHold(when(status.backupsRollAt))}</p>
    </div>
  );
}
