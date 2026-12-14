import type { Dict, Lang } from "@/i18n/dictionary";
import { parseMessage, type Inline } from "@/lib/format";
import { mentionsAsText } from "@/lib/mentions";
import type { DirectMessageWire, MentionWire } from "@/lib/realtime/direct";
import { pathTo } from "@/site/routes";

/**
 * Browser notifications for mentions and direct messages. This file is the rules, as pure functions: what a
 * notification says, where a click on it goes, when one is raised and how the list of muted servers is kept. The
 * browser calls (Notification, localStorage) live in src/components/notifications.
 */

/** How many characters of a message a notification carries; the system cuts it again where its own space ends. */
export const NOTIFICATION_TEXT_LENGTH = 140;

function inlineText(nodes: Inline[], names: ReadonlyMap<string, string>, fallback: string): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
        case "code":
          return node.text;
        case "link":
          return node.text;
        case "strong":
        case "em":
          return inlineText(node.children, names, fallback);
        case "mention":
          return `@${names.get(node.userId) ?? fallback}`;
      }
    })
    .join("");
}

/**
 * A message's text as one plain line for a notification: bold, italic, code and links shown as the words inside them,
 * a mention token as @Name (`names` maps user ids to display names, `fallback` stands for an id outside it), white
 * space collapsed and the whole cut to `max` characters with "…".
 */
export function notificationText(
  content: string,
  names: ReadonlyMap<string, string>,
  fallback: string,
  max = NOTIFICATION_TEXT_LENGTH,
): string {
  const flat = parseMessage(content)
    .map((block) => (block.type === "code" ? mentionsAsText(block.text, names, fallback) : inlineText(block.children, names, fallback)))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(flat);
  return chars.length <= max ? flat : `${chars.slice(0, max).join("").trimEnd()}…`;
}

/** What the browser is told to show, and where a click on it goes. */
export interface NotificationContent {
  title: string;
  body: string;
  /** Two notifications with the same tag replace each other, so a message heard by two open tabs shows once. */
  tag: string;
  /** The page the click opens: the conversation, or the channel the mention is in. */
  path: string;
}

/** The notification for a direct message from someone else. */
export function directNotification(message: DirectMessageWire, t: Dict, lang: Lang): NotificationContent {
  return {
    title: t.notifications.directTitle(message.author?.name ?? t.chat.deletedUser),
    body: notificationText(message.content, new Map(), t.chat.deletedUser),
    tag: `dm:${message.id}`,
    path: pathTo(lang, "conversation", { id: message.conversationId }),
  };
}

/** The notification for a mention, from the event the server built (its text is already plain). */
export function mentionNotification(mention: MentionWire, t: Dict, lang: Lang): NotificationContent {
  return {
    title: t.notifications.mentionTitle(mention.author.name, mention.channelName, mention.serverName),
    body: mention.text,
    tag: `mention:${mention.messageId}`,
    path: pathTo(lang, "channel", { id: mention.serverId, channelId: mention.channelId }),
  };
}

/**
 * Whether a notification is raised now: the person allowed it and the tab is in the background. A tab in front shows the
 * message itself, and its unread marks, so a notification on top would only repeat it.
 */
export function shouldNotify(environment: { permission: string | undefined; visibilityState: string }): boolean {
  return environment.permission === "granted" && environment.visibilityState === "hidden";
}

/**
 * The servers a person turned notifications off for, as the browser stores them: a JSON array of server ids. Anything
 * else (nothing stored, damaged text, a value of another shape) reads as no server turned off, so a bad value never
 * hides a notification the person wants.
 */
export function parseMutedServers(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === "string")) : new Set();
  } catch {
    return new Set();
  }
}

/** The set with one server turned off (`muted` true) or on again. */
export function withServerMuted(muted: ReadonlySet<string>, serverId: string, mute: boolean): Set<string> {
  const next = new Set(muted);
  if (mute) next.add(serverId);
  else next.delete(serverId);
  return next;
}
