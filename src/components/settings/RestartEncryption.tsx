"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSealedChannelNames } from "@/components/chat/SealedNames";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";
import type { ServerSettingsOk } from "@/lib/chat-page-data/types";
import { pathTo } from "@/site/routes";

type Group = NonNullable<ServerSettingsOk["restartable"]>[number];

/**
 * The owner's restart of a broken encrypted group (POST /api/servers/[id]/e2ee/restart): one button for each open group, and a
 * dialog that says what is lost before anything is sent. The server asks for a fresh second step, whose prompt opens over the
 * dialog. It is a native dialog, so the page behind it is inert, Escape closes it and focus comes back.
 */
export default function RestartEncryption({ serverId, groups }: { serverId: string; groups: Group[] }) {
  const router = useRouter();
  const { lang, t, err } = useI18n();
  const r = t.encryptionRestart;
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const channelName = useSealedChannelNames(serverId, groups.flatMap((g) => (g.channel ? [g.channel] : [])));
  const [asking, setAsking] = useState<Group | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const nameOf = (group: Group) => {
    if (!group.channel) return r.serverGroup;
    const name = channelName(group.channel);
    return name ? r.channelGroup(name) : r.channelUnnamed;
  };

  useEffect(() => {
    const node = dialog.current;
    if (!node || !asking || node.open) return;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
  }, [asking]);

  const close = () => {
    const node = dialog.current;
    if (node?.open && typeof node.close === "function") node.close();
    else node?.removeAttribute("open");
    setAsking(null);
    setError(null);
  };

  const restart = async (group: Group) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetchWithReverification(`/api/servers/${serverId}/e2ee/restart`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ acknowledged: true, groupId: group.groupId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? err(data.error) : r.failed);
        return;
      }
      close();
      setDone(true);
      router.refresh();
    } catch {
      setError(r.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="settings-lead">{r.lead}</p>
      {groups.length === 0 ? (
        !done && <p className="settings-lead">{r.empty}</p>
      ) : (
        <ul className="restart-groups">
          {groups.map((group) => (
            <li key={group.groupId}>
              <span>{nameOf(group)}</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-label={r.openFor(nameOf(group))}
                onClick={() => {
                  setDone(false);
                  setAsking(group);
                }}
              >
                {r.open}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="settings-lead restart-done" role="status">
        {done && (
          <>
            {r.done} <Link href={pathTo(lang, "server", { id: serverId })}>{r.openServer}</Link>
          </>
        )}
      </p>

      <dialog
        ref={dialog}
        className="factor-dialog restart-dialog"
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) close();
        }}
      >
        {asking && (
          <div className="factor-dialog-body">
            <h2 id={titleId} className="restart-title">
              {r.dialogTitle}
            </h2>
            <p>{r.dialogLead(nameOf(asking))}</p>
            <div>
              <h3 className="settings-subheading">{r.loseTitle}</h3>
              <ul className="restart-list">
                <li>{r.loseBroken}</li>
                <li>{r.loseUnopened}</li>
                <li>{r.loseWaiting}</li>
                {/* The chat pages read the server's group only, so nothing fetches what a private channel's group still holds */}
                {asking.channel && <li>{r.loseUnfetched}</li>}
              </ul>
              <h3 className="settings-subheading">{r.keepTitle}</h3>
              <ul className="restart-list">
                <li>{r.keepHistory}</li>
                {!asking.channel && <li>{r.keepUnfetched}</li>}
              </ul>
            </div>
            <p>{r.after}</p>
            <p className={error ? "inline-error" : "restart-no-error"} role="alert">
              {error}
            </p>
            <div className="restart-actions">
              <button type="button" className="btn btn-secondary" onClick={close} disabled={busy}>
                {r.cancel}
              </button>
              <button type="button" className="btn btn-danger" onClick={() => restart(asking)} disabled={busy}>
                {busy ? r.working : r.confirm}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
