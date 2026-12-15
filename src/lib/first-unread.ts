/** What the list needs of a message to find the first unread one. */
export interface UnreadCandidate {
  id: string;
  status: string;
  createdAt?: string;
  author?: { id: string } | null;
  member: { user: { id: string } } | null;
}

/**
 * Where the unread messages of an opened channel begin. `readAt` is the person's read marker when the channel was
 * opened. The first unread message is the first one by someone else that the server stamped after it. A message of the
 * person's own is never unread, and a message not yet stored (no server time) is not either.
 *
 * `known` is false when the answer cannot be trusted yet: every message held is newer than the marker and there are
 * older ones on the server, so the real first unread may be among them.
 */
export function findFirstUnread(
  messages: readonly UnreadCandidate[],
  readAt: string | null,
  viewerId: string,
  hasOlder: boolean,
): { id: string | null; known: boolean } {
  if (!readAt) return { id: null, known: true };
  const marker = Date.parse(readAt);
  if (Number.isNaN(marker)) return { id: null, known: true };
  const stored = messages.filter((m) => m.status === "SENT" && m.createdAt);
  const isNew = (m: UnreadCandidate) => Date.parse(m.createdAt as string) > marker;
  const first = stored.find((m) => isNew(m) && (m.author?.id ?? m.member?.user.id) !== viewerId);
  if (!first) return { id: null, known: true };
  const oldest = stored[0];
  const known = !hasOlder || (oldest !== undefined && !isNew(oldest));
  return { id: first.id, known };
}
