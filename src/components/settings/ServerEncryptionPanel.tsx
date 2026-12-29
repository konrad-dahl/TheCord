"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import { fetchWithReverification } from "@/lib/reverify-client";
import { hasHistory } from "@/lib/server-names";
import type { CutoverStatus, LegacyCounts } from "@/lib/legacy-cutover";
import type { SwitchNamesOnWire } from "@/lib/sealed-names";

/** A refusal of the device's side of the switch whose reason the person reads as it stands: nothing was sent to the server. */
export class SealRefused extends Error {}

/** Where the person's device stands on a page that runs the encryption, while it cannot seal names yet. */
export type DeviceStanding = "opening" | "failed" | "setup";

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
  sealNames?: () => Promise<SwitchNamesOnWire>;
  /**
   * Runs once the server accepted the switch, still under the "Switching..." button: the page sends the name key into the server's group
   * again, so the devices that have the server open take it. A failure is logged and leaves the switch as it is; the key was already
   * sent before the switch (see `sealNames` in DeviceEncryptionPanel) and the owner's device sends it again whenever the server is opened.
   */
  afterSwitch?: () => Promise<void>;
  /** Set on a page that runs the encryption while its device cannot seal names yet: it opens, it did not open, or it has no identity. */
  device?: DeviceStanding;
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
 * offers the deletion with the same confirmation; after the deletion it says when the backups roll over. A server with no
 * history has neither act: the owner's device seals its names when the server is opened (`sealNewServer`), and the panel says
 * whether that has happened.
 */
export default function ServerEncryptionPanel({ serverId, status, legacy, backupWindowDays, sealNames, afterSwitch, device }: ServerEncryptionPanelProps) {
  const router = useRouter();
  const { lang, t, err } = useI18n();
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
      // Nothing is sent to the server until the names are sealed and their key is where the other members' devices find it
      const names = path === "switch" ? await sealNames?.() : undefined;
      const res = await fetchWithReverification(`/api/servers/${serverId}/e2ee/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ acknowledged: true, ...(names && { names }) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error === "names_mismatch" ? e.namesChanged : typeof data.error === "string" ? err(data.error) : failed);
        setBusy(false);
        return;
      }
      if (path === "switch") await afterSwitch?.().catch((reason) => console.error("Failed to send the server's name key after the switch:", reason));
      setUnderstood(false);
      router.refresh();
      setBusy(false);
    } catch (reason) {
      setError(reason instanceof SealRefused ? reason.message : failed);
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

  // Why the switch button is off on a page that cannot seal the names: the main origin does not run the encryption, the chat origin may still be opening the device
  const deviceNote =
    device === "opening" ? (
      <p className="settings-lead" role="status">
        {t.sealedChannels.starting}
      </p>
    ) : device === "failed" ? (
      <p className="inline-error" role="alert">
        {t.sealedChannels.failed}
      </p>
    ) : device === "setup" ? (
      <p className="settings-lead" role="status">
        {e.needsIdentity}{" "}
        <Link href={pathTo(lang, "server", { id: serverId })}>{e.openServer}</Link>
      </p>
    ) : (
      <p className="settings-lead">{e.needsEncryptedApp}</p>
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
      {path === "switch" && !sealNames && deviceNote}
      <p className={error ? "inline-error" : undefined} role={error ? "alert" : undefined}>
        {error}
      </p>
    </div>
  );

  // Nothing was written before the encryption, so there is nothing to switch by hand, freeze or delete
  if (!status.purgedAt && !hasHistory(legacy)) {
    return (
      <div className="server-encryption encryption-settled">
        {status.frozen ? (
          <>
            <p className="settings-lead">{status.enabledAt && e.switchedOn(when(status.enabledAt))}</p>
            <p className="settings-lead">{e.namesSealed}</p>
          </>
        ) : (
          <>
            <p className="settings-lead">{e.namesPending}</p>
            <Link href={pathTo(lang, "server", { id: serverId })} className="btn btn-secondary btn-sm">
              {e.openToSeal}
            </Link>
          </>
        )}
      </div>
    );
  }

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
