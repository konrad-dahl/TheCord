"use client";

import { useState, useSyncExternalStore } from "react";
import { useI18n } from "@/i18n/I18nProvider";

/** A restart of a group by the server's owner: of the whole server's (`channelId: null`) or of a private channel's. */
export interface Restarted {
  channelId: string | null;
  at: string;
}

const keyOf = (serverId: string, r: Restarted) => `restart-seen:${serverId}:${r.channelId ?? ""}:${r.at}`;

/** A browser that refuses storage shows the note again at the next visit. */
function seen(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

const nothingToFollow = () => () => undefined;

/** One note, over the messages until the person says they have read it (remembered in this browser). */
function Note({ storageKey, restart }: { storageKey: string; restart: Restarted }) {
  const { t } = useI18n();
  const stored = useSyncExternalStore(nothingToFollow, () => seen(storageKey), () => true);
  const [dismissed, setDismissed] = useState(false);
  if (stored || dismissed) return null;
  const when = new Date(restart.at).toLocaleString(t.dateLocale, { day: "numeric", month: "short", year: "numeric" });
  const dismiss = () => {
    try {
      localStorage.setItem(storageKey, "1");
    } catch {
      // Dismissed for this visit
    }
    setDismissed(true);
  };
  return (
    <div className="restart-note" role="status" data-restart-note>
      <p>{restart.channelId ? t.sealedChannels.restartedChannel(when) : t.sealedChannels.restartedServer(when)}</p>
      <button type="button" className="btn btn-secondary btn-sm" onClick={dismiss}>
        {t.sealedChannels.restartedDismiss}
      </button>
    </div>
  );
}

/** What the server's members are told after its owner restarted an encrypted group (GET /api/e2ee/servers/[serverId]/groups, `restarted`). */
export default function RestartNotes({ serverId, restarts }: { serverId: string; restarts: Restarted[] }) {
  return restarts.map((restart) => <Note key={keyOf(serverId, restart)} storageKey={keyOf(serverId, restart)} restart={restart} />);
}
