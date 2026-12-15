"use client";

import { useId, useState } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { NotificationChoices, useServerNotifications } from "./ServerNotifications";

/**
 * The server's notification setting, in the server's header for every member: a button that names the current choice
 * and opens the three choices under it (all messages, mentions only, muted). The choice is the default of every channel
 * of the server that has none of its own; a channel's menu sets its own. It reads and writes through the workspace's
 * copy of the settings, so the channel list and the unread marks change with it.
 */
export default function ServerNotificationButton() {
  const { t } = useI18n();
  const { settings, set } = useServerNotifications();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const panelId = useId();
  const level = settings.server ?? "ALL";

  return (
    <div className="server-notify-wrap">
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((was) => !was)}
      >
        <Icon name={level === "MUTED" ? "bell-off" : "bell"} /> {t.notifications.serverButton}: {t.notifications.levels[level]}
      </button>
      {open && (
        <div id={panelId} className="server-notify">
          <NotificationChoices
            role="radio"
            label={t.notifications.serverPanel}
            value={settings.server}
            busy={busy}
            onPick={async (next) => {
              setBusy(true);
              setFailed(false);
              const saved = await set(null, next);
              setBusy(false);
              if (!saved) setFailed(true);
            }}
          />
          {failed && (
            <p className="inline-error" role="alert">
              {t.notifications.saveFailed}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
