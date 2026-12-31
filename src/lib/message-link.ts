import { pathTo } from "@/site/routes";
import type { Lang } from "@/i18n/dictionary";

/** The query key of a link to one message. */
export const MESSAGE_PARAM = "m";

/** The address that opens a channel at one message: /servers/<id>/<channel>?m=<message id>, under /en for English. */
export function messagePath(lang: Lang, serverId: string, channelId: string, messageId: string): string {
  return `${pathTo(lang, "channel", { id: serverId, channelId })}?${MESSAGE_PARAM}=${encodeURIComponent(messageId)}`;
}

/**
 * The message a `?m=` value names, or null. The value comes from an address anyone can write, so only the shape of an id
 * is taken (letters, digits, dash and underscore, up to 64); the device that opens the channel says whether it exists.
 */
export function messageIdFromParam(value: string | string[] | undefined): string | null {
  const text = Array.isArray(value) ? value[0] : value;
  return typeof text === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(text) ? text : null;
}
