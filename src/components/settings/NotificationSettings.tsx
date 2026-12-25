"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { requestNotificationPermission, useNotificationPermission } from "@/components/notifications/permission";
import { NotificationChoices } from "@/components/notifications/ServerNotifications";
import ClosedBrowserPush from "@/components/settings/ClosedBrowserPush";
import type { NotificationLevel } from "@/lib/notification-levels";

/**
 * The notification settings: whether this browser may show notifications (the person is asked when they press the
 * button, never before), and per server what it counts and notifies about: all messages, mentions only, or nothing.
 * The per-server choice is saved on the person's account (PUT /api/servers/[id]/notifications), so it follows them to
 * every device; a channel's own choice is in the channel's menu. Direct messages belong to no server, so they follow the
 * browser's permission alone. While the encryption switch is on (`closedPush`) a person can also turn on alerts for a closed browser.
 */
export default function NotificationSettings({ servers, closedPush = false }: { servers: { id: string; name: string; level?: NotificationLevel | null }[]; closedPush?: boolean }) {
  const { t } = useI18n();
  const permission = useNotificationPermission();
  const [asking, setAsking] = useState(false);
  const [levels, setLevels] = useState<Record<string, NotificationLevel | null>>(() =>
    Object.fromEntries(servers.map((server) => [server.id, server.level ?? null])),
  );
  const [saving, setSaving] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const status = {
    unsupported: t.notifications.statusUnsupported,
    default: t.notifications.statusOff,
    granted: t.notifications.statusOn,
    denied: t.notifications.statusBlocked,
  };

  const turnOn = async () => {
    setAsking(true);
    try {
      await requestNotificationPermission();
    } finally {
      setAsking(false);
    }
  };

  const choose = async (serverId: string, level: NotificationLevel | null) => {
    setSaving(serverId);
    setFailed(false);
    try {
      const res = await fetch(`/api/servers/${serverId}/notifications`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ channelId: null, level }),
      });
      if (!res.ok) throw new Error("refused");
      const { settings } = (await res.json()) as { settings: { server: NotificationLevel | null } };
      setLevels((prev) => ({ ...prev, [serverId]: settings.server }));
    } catch {
      setFailed(true);
    } finally {
      setSaving(null);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="settings-notifications">
      <h2 id="settings-notifications" className="settings-heading">
        {t.notifications.title}
      </h2>
      <div className="settings-body">
        <p className="gdpr-text">{t.notifications.intro}</p>

        {permission && (
          <p className="gdpr-text" role="status">
            {status[permission]}
          </p>
        )}
        {permission === "default" && (
          <button type="button" className="btn btn-secondary" onClick={turnOn} disabled={asking}>
            {t.notifications.enable}
          </button>
        )}

        {closedPush && <ClosedBrowserPush />}

        <h3 className="settings-subheading">{t.notifications.serversTitle}</h3>
        <p className="gdpr-text">{t.notifications.serversText}</p>
        {failed && (
          <p className="inline-error" role="alert">
            {t.notifications.saveFailed}
          </p>
        )}
        {servers.length === 0 ? (
          <p className="gdpr-text">{t.notifications.noServers}</p>
        ) : (
          <ul className="notification-servers">
            {servers.map((server) => (
              <li key={server.id}>
                <p className="notification-server-name">{server.name || t.sealedChannels.serverNameLocked}</p>
                <NotificationChoices
                  role="radio"
                  label={t.notifications.serverGroup(server.name || t.sealedChannels.serverNameLocked)}
                  value={levels[server.id] ?? null}
                  busy={saving === server.id}
                  onPick={(level) => void choose(server.id, level)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
