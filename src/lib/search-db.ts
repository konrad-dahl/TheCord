import { Prisma, type PrismaClient } from "@prisma/client";
import { MARK_END, MARK_START, SEARCH_PAGE_SIZE, type ParsedQuery, type SearchCursor } from "./search";

/** What narrows a search. The server is always one of them: a search never leaves it, and neither does it leave the channels the person reads. */
export interface SearchFilters {
  serverId: string;
  /**
   * The channels of the server the person may read (readableChannelIds in lib/channel-access.ts). Required, so a search
   * cannot be written without saying whose eyes it is for; a message of any other channel is never a hit, and none
   * at all means no hits.
   */
  channelIds: readonly string[];
  query: ParsedQuery;
  /** A user id: only what this person wrote in the server, whether or not they still belong to it. */
  from?: string;
  channelId?: string;
  /** Sent before this time. */
  before?: Date;
  /** Sent at or after this time. */
  after?: Date;
  /** Continue after this hit. */
  cursor?: SearchCursor | null;
}

/** A hit before its message is loaded: the message's id and its snippet with the marks the database put in. */
export interface SearchRow {
  id: string;
  sentAt: Date;
  sequence: number;
  snippet: string;
}

/**
 * The matching messages of one server, newest first (the order the chat lists them in), one page and one more row to
 * tell whether another page follows. Matching runs on the generated column "searchVector" (GIN index), so a search
 * reads the index and then only the rows it found. The snippet is cut by ts_headline from the text with its mention
 * tokens taken out, and the matched words are wrapped in two control characters that cannot be typed into a message
 * (they are removed from the text first), never in markup.
 */
export async function searchRows(db: Pick<PrismaClient, "$queryRaw">, filters: SearchFilters): Promise<SearchRow[]> {
  // Prisma sends a Date as a timestamp with zone; the column holds UTC, so the comparison is made in UTC whatever the session's zone is
  const utc = (date: Date) => Prisma.sql`(${date}::timestamptz AT TIME ZONE 'UTC')`;
  const { serverId, channelIds, query, from, channelId, before, after, cursor } = filters;
  if (channelIds.length === 0) return [];
  const tsquery = query.head
    ? Prisma.sql`(plainto_tsquery('simple', ${query.head}) && to_tsquery('simple', ${query.tail}))`
    : Prisma.sql`to_tsquery('simple', ${query.tail})`;

  const where: Prisma.Sql[] = [
    Prisma.sql`m."serverId" = ${serverId}`,
    Prisma.sql`m."channelId" IN (${Prisma.join([...channelIds])})`,
    Prisma.sql`m."searchVector" @@ ${tsquery}`,
  ];
  // The author is the account on the message, so what a person wrote before a kick or a ban still matches; a message
  // whose account was deleted has none and matches no author
  if (from) where.push(Prisma.sql`m."authorUserId" = ${from}`);
  if (channelId) where.push(Prisma.sql`m."channelId" = ${channelId}`);
  if (before) where.push(Prisma.sql`m."sentAt" < ${utc(before)}`);
  if (after) where.push(Prisma.sql`m."sentAt" >= ${utc(after)}`);
  if (cursor) {
    where.push(
      Prisma.sql`(m."sentAt", m.sequence, m.id) < (${utc(cursor.sentAt)}, ${cursor.sequence}::int, ${cursor.id}::text)`,
    );
  }

  const options = `StartSel=${MARK_START}, StopSel=${MARK_END}, MaxFragments=1, MaxWords=24, MinWords=8, ShortWord=1`;
  const cleaned = Prisma.sql`btrim(regexp_replace(regexp_replace(regexp_replace(h.content, '<@[A-Za-z0-9_-]{1,64}>', '', 'g'), '[\\x01\\x02]', '', 'g'), '\\s+', ' ', 'g'))`;

  // The matches are found first and sorted after (MATERIALIZED): left to itself the planner walks the server's messages
  // newest first and filters each one for the words, which reads the whole server when the words are rare. Asked for
  // the matches alone, it reads them from the GIN index.
  return db.$queryRaw<SearchRow[]>`
    WITH found AS MATERIALIZED (
      SELECT m.id, m."sentAt", m.sequence, m.content
      FROM "Message" m
      WHERE ${Prisma.join(where, " AND ")}
    )
    SELECT h.id, h."sentAt", h.sequence,
           ts_headline('simple', ${cleaned}, ${tsquery}, ${options}) AS snippet
    FROM (
      SELECT f.id, f."sentAt", f.sequence, f.content
      FROM found f
      ORDER BY f."sentAt" DESC, f.sequence DESC, f.id DESC
      LIMIT ${SEARCH_PAGE_SIZE + 1}
    ) h
    ORDER BY h."sentAt" DESC, h.sequence DESC, h.id DESC`;
}
