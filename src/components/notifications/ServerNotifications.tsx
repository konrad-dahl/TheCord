"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useDirect } from "@/components/direct/DirectProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { NOTIFICATION_LEVELS, resolveLevel, type NotificationLevel, type ServerSettings } from "@/lib/notification-levels";

/**
 * The person's notification settings for the server on show, kept on the server (PUT /api/servers/[id]/notifications)
 * and held here so the server menu, the channel menus and the unread picture read one copy. A change is sent, and the
 * answer (the settings as the server now has them) replaces the copy. A change made on another device or tab reaches
 * this one as `notifications.changed` on the person's own stream, so no page asks on a timer.
 */

const empty: ServerSettings = { server: null, channels: {} };

interface ServerNotificationsValue {
  settings: ServerSettings;
  /** Set (or with null clear) the server's default (`channelId` null) or one channel's level. Resolves false when it was refused. */
  set: (channelId: string | null, level: NotificationLevel | null) => Promise<boolean>;
}

const Context = createContext<ServerNotificationsValue>({ settings: empty, set: async () => false });

export function useServerNotifications(): ServerNotificationsValue {
  return useContext(Context);
}

/**
 * Hold the settings for one server. `onChanged` runs after the copy changed (the workspace asks the server for what is
 * unread again, since the level decides what counts).
 */
export function useServerNotificationState(serverId: string, initial: ServerSettings, onChanged: () => void): ServerNotificationsValue {
  const [settings, setSettings] = useState(initial);
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/servers/${serverId}/notifications`, { credentials: "include" });
      if (!res.ok) return;
      setSettings((await res.json()).settings as ServerSettings);
      changed.current();
    } catch {
      // The copy stays as it was until the next change or connect
    }
  }, [serverId]);

  const { subscribe } = useDirect();
  useEffect(
    () =>
      subscribe((signal) => {
        if (signal.type === "notifications.changed" && signal.serverId === serverId) void load();
      }),
    [subscribe, serverId, load],
  );

  const set = useCallback(
    async (channelId: string | null, level: NotificationLevel | null) => {
      try {
        const res = await fetch(`/api/servers/${serverId}/notifications`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ channelId, level }),
        });
        if (!res.ok) return false;
        setSettings((await res.json()).settings as ServerSettings);
        changed.current();
        return true;
      } catch {
        return false;
      }
    },
    [serverId],
  );

  return { settings, set };
}

export function ServerNotificationsProvider({ value, children }: { value: ServerNotificationsValue; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** The choices for one setting as a row of buttons, the current one marked. `inherit` adds "follow the server" (a channel's own way back). */
export function NotificationChoices({
  value,
  onPick,
  label,
  role,
  inherit,
  busy = false,
}: {
  /** The level chosen, or null when nothing is chosen (a channel that follows its server, a server never set). */
  value: NotificationLevel | null;
  onPick: (level: NotificationLevel | null) => void;
  label: string;
  /** "radio" in a radiogroup of its own, "menuitemradio" inside a menu. */
  role: "radio" | "menuitemradio";
  /** Offers a way back to following the server, with its level in the words. */
  inherit?: { level: NotificationLevel };
  busy?: boolean;
}) {
  const { t } = useI18n();
  const choices: { level: NotificationLevel | null; text: string; hint?: string; on: boolean }[] = [];
  if (inherit) {
    choices.push({ level: null, text: t.notifications.inherit(t.notifications.levels[inherit.level]), on: value === null });
  }
  for (const level of NOTIFICATION_LEVELS) {
    choices.push({ level, text: t.notifications.levels[level], hint: t.notifications.levelHints[level], on: value === level });
  }
  // A server that was never set follows "all messages" without a row: it shows as that choice
  if (!inherit && value === null) choices.find((c) => c.level === "ALL")!.on = true;

  const body = choices.map((choice) => (
    <button
      key={choice.level ?? "inherit"}
      type="button"
      role={role}
      aria-checked={choice.on}
      className={`notify-choice${choice.on ? " is-on" : ""}`}
      disabled={busy}
      onClick={() => onPick(choice.level)}
    >
      <span className="notify-choice-mark" aria-hidden="true" />
      <span className="notify-choice-text">
        <span className="notify-choice-label">{choice.text}</span>
        {choice.hint && <span className="notify-choice-hint">{choice.hint}</span>}
      </span>
    </button>
  ));
  return role === "radio" ? (
    <div className="notify-choices" role="radiogroup" aria-label={label}>
      {body}
    </div>
  ) : (
    <div className="notify-choices" role="group" aria-label={label}>
      {body}
    </div>
  );
}

/** The level a channel follows, for a label or a mark: its own, else the server's, else all messages. */
export function levelOfChannel(settings: ServerSettings, channelId: string): NotificationLevel {
  return resolveLevel(settings, channelId).level;
}
