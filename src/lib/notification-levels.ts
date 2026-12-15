/**
 * What each member wants to hear, kept on the server (the NotificationSetting table). One of three levels, set for a
 * whole server or for one of its channels:
 *
 *  - ALL: every message is unread and counts; mentions and replies raise an alert (and, once the person has chosen
 *    "all messages" themselves, so does every other message).
 *  - MENTIONS: a message is unread only when it mentions the person or answers one of theirs; those alone raise an alert.
 *  - MUTED: nothing is unread, nothing counts, nothing raises an alert.
 *
 * A channel follows its own row, else the server's row, else ALL (no row at all is how things were before the table).
 * The level only dims what a person already reads: the queries and routes that use it ask canReadChannel first, so a
 * setting never grants access to a channel. This file is the rules, pure; the table is read and written in
 * notification-settings.ts.
 */

export const NOTIFICATION_LEVELS = ["ALL", "MENTIONS", "MUTED"] as const;

/** The same three words as the NotificationLevel enum of the database, written here so a browser bundle needs no Prisma. */
export type NotificationLevel = (typeof NOTIFICATION_LEVELS)[number];

export function isNotificationLevel(value: unknown): value is NotificationLevel {
  return typeof value === "string" && (NOTIFICATION_LEVELS as readonly string[]).includes(value);
}

/** One stored setting: a channel's, or the server's default when `channelId` is null. */
export interface SettingRow {
  channelId: string | null;
  level: NotificationLevel;
}

/** A person's settings for one server as a client holds them: the default (null: none set) and the channels that have their own. */
export interface ServerSettings {
  server: NotificationLevel | null;
  channels: Record<string, NotificationLevel>;
}

export function toServerSettings(rows: readonly SettingRow[]): ServerSettings {
  const settings: ServerSettings = { server: null, channels: {} };
  for (const row of rows) {
    if (row.channelId === null) settings.server = row.level;
    else settings.channels[row.channelId] = row.level;
  }
  return settings;
}

/**
 * What a channel follows: the level, and whether the person chose it themselves (a row of the channel or of the server)
 * or it is the default that applies when nothing was ever chosen.
 */
export function resolveLevel(settings: ServerSettings, channelId: string): { level: NotificationLevel; explicit: boolean } {
  const own = settings.channels[channelId];
  if (own) return { level: own, explicit: true };
  if (settings.server) return { level: settings.server, explicit: true };
  return { level: "ALL", explicit: false };
}

/** The level a channel follows, from the rows of one member. */
export function levelFor(rows: readonly SettingRow[], channelId: string): NotificationLevel {
  return resolveLevel(toServerSettings(rows), channelId).level;
}

/** What a channel's unread state is once the level has had its say. `replies` counts unread answers to the person's messages. */
export function applyLevel(
  level: NotificationLevel,
  counts: { unread: number; mentions: number; replies: number },
): { unread: boolean; mentions: number } {
  switch (level) {
    case "MUTED":
      return { unread: false, mentions: 0 };
    case "MENTIONS":
      return { unread: counts.mentions > 0 || counts.replies > 0, mentions: counts.mentions };
    default:
      return { unread: counts.unread > 0, mentions: counts.mentions };
  }
}

/** Why a message is worth an alert to someone, strongest first: they are mentioned, it answers them, or it is just a message. */
export type AlertReason = "mention" | "reply" | "message";

/**
 * Whether a new message raises an alert for a person whose channel follows `follows`. `reason` is the strongest thing it
 * is to them: a message that is neither a mention of them nor a reply to them is `"message"`. A plain message alerts
 * only when the person chose "all messages" themselves, so a person who never touched the setting hears what they
 * did before (mentions) and the new level is an opt-in.
 */
export function alertsFor(follows: { level: NotificationLevel; explicit: boolean }, reason: AlertReason): boolean {
  switch (follows.level) {
    case "MUTED":
      return false;
    case "MENTIONS":
      return reason !== "message";
    default:
      return reason !== "message" || follows.explicit;
  }
}

