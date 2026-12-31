"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { NotificationChoices } from "@/components/notifications/ServerNotifications";
import ClosedBrowserPush from "@/components/settings/ClosedBrowserPush";
import type { NotificationLevel } from "@/lib/notification-levels";

/**
 * The notification settings: per server what it counts and alerts about (all messages, mentions only, or nothing), and, while the
 * encryption switch is on (`closedPush`), whether this browser is sent alerts. Those are Web Push, the only alerts there are: they reach
 * a closed TheCord and an open tab in the background alike, and ClosedBrowserPush asks the browser for the permission when its button is
 * pressed, never before. The per-server choice is saved on the person's account (PUT /api/servers/[id]/notifications), so it follows
 * them to every device; a channel's own choice is in the channel's menu. Direct messages belong to no server, so no choice here covers them.
 */
export default function NotificationSettings({ servers, closedPush = false }: { servers: { id: string; name: string; level?: NotificationLevel | null }[]; closedPush?: boolean }) {
  const { t } = useI18n();
  const [levels, setLevels] = useState<Record<string, NotificationLevel | null>>(() =>
    Object.fromEntries(servers.map((server) => [server.id, server.level ?? null])),
  );
  const [saving, setSaving] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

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
