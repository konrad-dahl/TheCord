"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { requestNotificationPermission, useNotificationPermission } from "@/components/notifications/permission";
import { setServerMuted, useMutedServers } from "@/components/notifications/mutedServers";

/**
 * The notification settings: whether this browser may show notifications (the person is asked when they press the
 * button, never before), and a switch per server for the mentions that server sends. Direct messages belong to no
 * server, so they follow the browser's permission alone.
 */
export default function NotificationSettings({ servers }: { servers: { id: string; name: string }[] }) {
  const { t } = useI18n();
  const permission = useNotificationPermission();
  const muted = useMutedServers();
  const [asking, setAsking] = useState(false);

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

        <h3 className="settings-subheading">{t.notifications.serversTitle}</h3>
        <p className="gdpr-text">{t.notifications.serversText}</p>
        {servers.length === 0 ? (
          <p className="gdpr-text">{t.notifications.noServers}</p>
        ) : (
          <ul className="notification-servers">
            {servers.map((server) => {
              const on = !muted.has(server.id);
              return (
                <li key={server.id}>
                  <label className="switch-field">
                    <span>{server.name}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={t.notifications.serverSwitch(server.name)}
                      className={`switch ${on ? "active" : ""}`}
                      onClick={() => setServerMuted(server.id, on)}
                    >
                      <span className="switch-knob" />
                    </button>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
