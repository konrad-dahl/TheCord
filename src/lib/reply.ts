/**
 * The quote above a reply: who wrote the original and the start of its text. The server builds it for every message
 * that answers another, so the list shows it even when the original is far above the page that was loaded.
 */
import type { PublicUser } from "./public-user";

/** How many characters of the original the quote carries. The quote shows one line and cuts it with an ellipsis. */
export const QUOTE_LENGTH = 140;

export interface ReplyQuote {
  id: string;
  /** The start of the original's text on one line. A mention stays a token (`<@userId>`); the reader shows it as @Name. */
  excerpt: string;
  /** The original's author in the public shape; null when their account is gone. */
  author: PublicUser | null;
  /** Set to true, and only then present, in a read by a person who has blocked the original's author. */
  authorBlocked?: true;
}

/**
 * The start of a message on one line: whitespace collapsed, at most `max` characters, "…" when it was cut. A mention
 * token is never cut in half, because a half token would show as text.
 */
export function excerpt(content: string, max = QUOTE_LENGTH): string {
  const flat = content.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  if (chars.length <= max) return flat;
  let cut = chars.slice(0, max).join("");
  const open = cut.lastIndexOf("<@");
  if (open !== -1 && !cut.slice(open).includes(">")) cut = cut.slice(0, open);
  return `${cut.trimEnd()}…`;
}
