import type { ConversationSummary } from "@/lib/direct";

/** Newest message first, as the list of conversations shows them; a conversation without a message goes last. */
export function sortConversations(list: ConversationSummary[]): ConversationSummary[] {
  return [...list].sort((a, b) => (b.last?.sentAt ?? "").localeCompare(a.last?.sentAt ?? ""));
}
