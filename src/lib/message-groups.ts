import { messageAuthor } from "@/lib/message-author";
import type { ClientMessage } from "@/components/chat/ChatContainer";

/** A run of messages by one person breaks after this long without one, so a late reply starts with the name again. */
export const GROUP_WINDOW_MS = 7 * 60 * 1000;

/**
 * Whether a message continues the run of the one before it: the same person, a short time apart, and nothing that
 * needs its own header (a reply's quote, an edit mark, a pin, a message still being sent or failed, a blocked
 * person's notice). Only the look changes: the row keeps its author and time for a screen reader.
 */
export function continuesRun(
  previous: ClientMessage | undefined,
  message: ClientMessage,
  options: { blockedIds?: ReadonlySet<string>; dividerBefore?: boolean } = {},
): boolean {
  if (!previous || options.dividerBefore) return false;
  if (previous.status !== "SENT" || message.status !== "SENT") return false;
  if (message.replyTo || message.replyToId || message.replyToDeleted) return false;
  if (message.editedAt || message.pinnedAt) return false;
  const author = messageAuthor(message);
  const before = messageAuthor(previous);
  if (!author || !before || author.id !== before.id) return false;
  if (options.blockedIds?.has(author.id)) return false;
  const gap = Date.parse(message.sentAt) - Date.parse(previous.sentAt);
  return Number.isFinite(gap) && gap >= 0 && gap < GROUP_WINDOW_MS;
}
