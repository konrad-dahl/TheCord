import type { PublicUser } from "./public-user";

/**
 * The person a message shows as its author: the account kept on the message, or, for a message that carries only its
 * membership (one this client is still sending, a direct message), the member's person. Null for "Deleted user".
 */
export function messageAuthor(message: { author?: PublicUser | null; member?: { user: PublicUser } | null }): PublicUser | null {
  return message.author ?? message.member?.user ?? null;
}
