import type { ClientMessage } from "@/components/chat/ChatContainer";
import { messageAuthor } from "./message-author";

/** What a list has already shown: the ids, and the time of the newest. */
export interface Heard {
  ids: ReadonlySet<string>;
  newest: number;
}

/**
 * Which messages of `messages` came in since `heard` was taken, for a screen reader to be told of, and what the list has
 * shown now. With nothing heard yet (the list's first look) none are new. A message is new when its id was not there and it
 * is no older than the newest that was, so an older page read in says nothing; one's own and a blocked person's never count,
 * nor does one that is still being sent.
 */
export function newMessages(
  heard: Heard | null,
  messages: readonly ClientMessage[],
  me: string,
  blocked: ReadonlySet<string>,
): { heard: Heard; arrived: ClientMessage[] } {
  const ids = new Set(heard?.ids);
  let newest = heard?.newest ?? 0;
  const arrived: ClientMessage[] = [];
  for (const message of messages) {
    if (message.status !== "SENT") continue;
    const at = Date.parse(message.sentAt);
    const author = messageAuthor(message)?.id;
    if (heard && !heard.ids.has(message.id) && at >= heard.newest && author !== me && !(author && blocked.has(author))) arrived.push(message);
    ids.add(message.id);
    if (at > newest) newest = at;
  }
  return { heard: { ids, newest }, arrived };
}
