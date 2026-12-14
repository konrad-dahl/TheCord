/**
 * Message search, the parts that need no database: how a typed query becomes the pieces of a Postgres tsquery, how the filters and
 * the cursor are read, and how the server's marked snippet becomes plain segments. The SQL itself is in search-db.ts.
 */
import { z } from "zod";

/** Hits on a page. */
export const SEARCH_PAGE_SIZE = 25;

/** A query shorter than this (after trimming) finds nothing, so a single typed letter does not scan the server. */
export const MIN_QUERY_LENGTH = 2;

/** The longest query taken in; the rest is dropped. */
export const MAX_QUERY_LENGTH = 200;

/** The most words a query uses before its last one. */
const MAX_WORDS = 7;

/** A mention token in stored content: the id inside it is not something anyone searches for. */
const MENTION_TOKEN = /<@[A-Za-z0-9_-]{1,64}>/g;

/** A typed query as the two pieces the database gets. */
export interface ParsedQuery {
  /** Every word but the last, as plain text for `plainto_tsquery`: each must be in the message. Empty for a one-word query. */
  head: string;
  /** The last word as a quoted tsquery lexeme with the prefix mark, `'bor':*`, so results arrive while it is typed. */
  tail: string;
}

/**
 * Read a typed query. Mention tokens are cut out, and the text is split on whitespace. The last piece loses what
 * is not a letter or a digit at its ends (a formatting marker, a quote, a full stop) and the two characters that
 * are special inside a quoted lexeme, so what reaches `to_tsquery` is a quoted word and the prefix mark of ours; the
 * database's own parser then reads the word the way it read the messages. The earlier pieces go to `plainto_tsquery`,
 * which takes any text. Null when there is nothing to search for: under two characters, or no word in it.
 */
export function parseQuery(q: string): ParsedQuery | null {
  const text = q.slice(0, MAX_QUERY_LENGTH).replace(MENTION_TOKEN, " ").trim();
  if (text.length < MIN_QUERY_LENGTH) return null;

  const pieces = text.split(/\s+/u);
  const last = (pieces.pop() ?? "")
    .replace(/['\\]/g, "")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (!last) return null;
  return { head: pieces.slice(-MAX_WORDS).join(" "), tail: `'${last.toLowerCase()}':*` };
}

/** The marks the database puts around a match in a snippet. Control characters that a person does not type. */
export const MARK_START = "\u0001";
export const MARK_END = "\u0002";

/** A piece of a snippet: text, and whether it is one of the matched words. */
export interface SnippetPart {
  text: string;
  match: boolean;
}

/**
 * The server's marked snippet as parts. Only the two marks have a meaning; every other character, `<` included, is
 * text for the browser to draw as text. A mark left open at the end runs to the end.
 */
export function toSnippetParts(marked: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let match = false;
  let text = "";
  const flush = () => {
    if (text) parts.push({ text, match });
    text = "";
  };
  for (const char of marked) {
    if (char === MARK_START) {
      flush();
      match = true;
    } else if (char === MARK_END) {
      flush();
      match = false;
    } else {
      text += char;
    }
  }
  flush();
  return parts;
}

/** A date for before and after: an ISO date or a full ISO time. */
const instant = z
  .string()
  .max(40)
  .refine((value) => /^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(value) && !Number.isNaN(new Date(value).getTime()), "Invalid date")
  .transform((value) => new Date(value));

const id = z.string().min(1).max(64);

export const searchParamsSchema = z.object({
  q: z.string().max(1000).default(""),
  from: id.optional(),
  channel: id.optional(),
  before: instant.optional(),
  after: instant.optional(),
  cursor: z.string().max(200).optional(),
});

export type SearchParams = z.infer<typeof searchParamsSchema>;

/** The query string of a request as the schema's input: an empty value counts as absent. */
export function searchInput(params: URLSearchParams): Record<string, string> {
  const input: Record<string, string> = {};
  for (const key of ["q", "from", "channel", "before", "after", "cursor"]) {
    const value = params.get(key);
    if (value !== null && value !== "") input[key] = value;
  }
  return input;
}

/** Where the next page starts: the position of the last hit of this one, in the order the hits are listed. */
export interface SearchCursor {
  sentAt: Date;
  sequence: number;
  id: string;
}

export function encodeCursor(cursor: SearchCursor): string {
  return Buffer.from(JSON.stringify([cursor.sentAt.getTime(), cursor.sequence, cursor.id])).toString("base64url");
}

/** The cursor in a request, or null when it is not one this server made. */
export function decodeCursor(value: string): SearchCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 3) return null;
    const [time, sequence, rowId] = parsed;
    if (typeof time !== "number" || !Number.isFinite(time)) return null;
    if (typeof sequence !== "number" || !Number.isInteger(sequence)) return null;
    if (typeof rowId !== "string" || rowId.length === 0 || rowId.length > 64) return null;
    const sentAt = new Date(time);
    if (Number.isNaN(sentAt.getTime())) return null;
    return { sentAt, sequence, id: rowId };
  } catch {
    return null;
  }
}
