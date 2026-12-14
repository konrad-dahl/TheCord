/**
 * Mentions. The content of a message keeps a mention as the token `<@userId>`. The id is the truth: names are not
 * unique, so every reader turns a token into "@Name" from the server's public member list, and a token whose person is
 * no longer in that list reads "@Deleted user". The composer shows "@Name" and writes the token (see `toTokens`).
 */

/** A token in stored content. Ids are uuids; the pattern accepts any id-like text so an older id shape also matches. */
const TOKEN = /<@([A-Za-z0-9_-]{1,64})>/g;

/** The same pattern anchored at one position, for a parser that walks the text. */
const TOKEN_AT = /<@([A-Za-z0-9_-]{1,64})>/y;

/** The token that starts at index `i` of the text, or null when none does. */
export function readMentionToken(text: string, i: number): { userId: string; length: number } | null {
  TOKEN_AT.lastIndex = i;
  const match = TOKEN_AT.exec(text);
  return match ? { userId: match[1], length: match[0].length } : null;
}

/** The most mention rows one message stores, so a message made of tokens cannot make a thousand rows. */
export const MAX_MENTIONS = 20;

export interface MentionPick {
  userId: string;
  name: string;
}

/** The ids named by the tokens of a text, each once, in order of appearance. */
export function tokenIds(content: string): string[] {
  const ids: string[] = [];
  for (const match of content.matchAll(TOKEN)) {
    if (!ids.includes(match[1])) ids.push(match[1]);
  }
  return ids;
}

/**
 * What the server keeps of a message's mentions: the token stays only for a member of the server, and any other token
 * becomes plain text (`@id`, without the brackets), so a stored token always names someone who could be mentioned.
 * `mentioned` holds the members' user ids that got a mention row; the author's own token stays text in the message
 * but earns no row (nobody is notified of what they wrote themselves).
 */
export function acceptMentions(
  content: string,
  memberUserIds: ReadonlySet<string>,
  authorUserId?: string,
): { content: string; mentioned: string[] } {
  const mentioned: string[] = [];
  const accepted = content.replace(TOKEN, (token, id: string) => {
    if (!memberUserIds.has(id)) return `@${id}`;
    if (id !== authorUserId && !mentioned.includes(id) && mentioned.length < MAX_MENTIONS) mentioned.push(id);
    return token;
  });
  return { content: accepted, mentioned };
}

export type MentionSegment =
  | { type: "text"; text: string }
  | { type: "mention"; userId: string; name: string; removed: boolean };

/**
 * A message's content as the segments a reader shows: plain text and mentions. `names` maps the user ids of the
 * server's current members to their display name; an id outside it is a person who left, and shows as `deletedLabel`.
 */
export function renderMentions(
  content: string,
  names: ReadonlyMap<string, string>,
  deletedLabel: string,
): MentionSegment[] {
  const segments: MentionSegment[] = [];
  let last = 0;
  for (const match of content.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) segments.push({ type: "text", text: content.slice(last, index) });
    const name = names.get(match[1]);
    segments.push({ type: "mention", userId: match[1], name: name ?? deletedLabel, removed: name === undefined });
    last = index + match[0].length;
  }
  if (last < content.length) segments.push({ type: "text", text: content.slice(last) });
  return segments;
}

/** Content as plain text, a token as "@Name": for places that show one line (the server list's preview). */
export function mentionsAsText(content: string, names: ReadonlyMap<string, string>, deletedLabel: string): string {
  return content.replace(TOKEN, (_token, id: string) => `@${names.get(id) ?? deletedLabel}`);
}

/**
 * The text the composer shows for stored content: every token as "@Name", with the picks that let `toTokens` write
 * the tokens back. Used when a message is opened for editing.
 */
export function toEditable(
  content: string,
  names: ReadonlyMap<string, string>,
  deletedLabel: string,
): { text: string; picks: MentionPick[] } {
  const picks: MentionPick[] = [];
  const text = content.replace(TOKEN, (_token, id: string) => {
    const name = names.get(id) ?? deletedLabel;
    picks.push({ userId: id, name });
    return `@${name}`;
  });
  return { text, picks };
}

/**
 * The composer's text with its "@Name" turned back into tokens. Only a name that was picked from the autocomplete
 * becomes a token: a typed "@Alice" that was never picked stays text. Picks are used in the order they were made, so
 * two members with the same name each keep their own id. Longer names win over their own prefixes ("@Ann Lee" over "@Ann").
 */
export function toTokens(text: string, picks: readonly MentionPick[]): string {
  if (picks.length === 0) return text;
  const queues = new Map<string, string[]>();
  for (const pick of picks) {
    const queue = queues.get(pick.name) ?? [];
    queue.push(pick.userId);
    queues.set(pick.name, queue);
  }
  const names = [...queues.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`@(${names.map(escapeRegExp).join("|")})`, "g");
  const taken = new Map<string, number>();
  return text.replace(pattern, (whole, name: string) => {
    const queue = queues.get(name);
    if (!queue) return whole;
    const n = taken.get(name) ?? 0;
    taken.set(name, n + 1);
    // Typed again by hand after the picks ran out: reuse the last pick of that name.
    return `<@${queue[Math.min(n, queue.length - 1)]}>`;
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The members the autocomplete offers for what follows an "@": names that contain the query, the ones that start with it first. */
export function filterMembers<T extends { name: string }>(members: readonly T[], query: string, limit = 6): T[] {
  const q = query.trim().toLocaleLowerCase();
  const starts: T[] = [];
  const contains: T[] = [];
  for (const member of members) {
    const name = member.name.toLocaleLowerCase();
    if (q === "" || name.startsWith(q)) starts.push(member);
    else if (name.includes(q)) contains.push(member);
  }
  return [...starts, ...contains].slice(0, limit);
}

/**
 * The query the caret is in, when it is in the middle of "@something": the text between the "@" and the caret, and where
 * the "@" is. The "@" has to start the text or follow whitespace, so an email address opens nothing. Null otherwise.
 * A name may hold spaces, so the query runs to the caret as long as it stays on the line and short.
 */
export function mentionQueryAt(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at === -1) return null;
  if (at > 0 && !/\s/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.includes("\n") || query.length > 32) return null;
  return { query, start: at };
}
