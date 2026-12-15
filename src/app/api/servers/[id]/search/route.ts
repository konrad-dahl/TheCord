import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { readableChannelIds } from "@/lib/channel-access";
import { toPublicMessage } from "@/lib/public-user";
import { markBlockedAuthors } from "@/lib/blocks";
import { messageWithAuthor } from "@/lib/realtime/message";
import {
  SEARCH_PAGE_SIZE,
  decodeCursor,
  encodeCursor,
  parseQuery,
  searchInput,
  searchParamsSchema,
  markCuts,
  toSnippetParts,
} from "@/lib/search";
import { searchRows } from "@/lib/search-db";
import { SEARCH_RATE, rateRefusal } from "@/lib/limits";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/servers/[id]/search?q=&from=&channel=&before=&after=&cursor=
 * Search the messages of every channel of the server the caller reads (requires membership; a private channel is
 * searched only for the owner, the moderators and the members listed on it, and for anyone else its messages are never
 * hits and its name is never in a result; a `channel` filter naming one finds nothing, as for a channel that does not exist).
 *
 * `q` is matched with Postgres full-text search in the 'simple' configuration: every word must be in the message and
 * the last one matches as a prefix. A query under two characters finds nothing. `from` is a user id (what that person
 * wrote), `channel` a channel id, `before` and `after` are dates (`after` is inclusive, `before` is not). The hits are
 * newest first, 25 to a page; `nextCursor` goes into `cursor` for the page after, and is null on the last one.
 *
 * Each hit is `{ message, channel, snippet }`: the message in its public shape (no email address; the author is null
 * for a message whose account is gone, and stays null whatever `from` says), the channel's id and name, and the
 * snippet as parts of plain text with the matched words marked (`{ text, match }`); no part holds markup. A hit whose
 * author the caller has blocked has `authorBlocked: true` on its message, as in the channel's own list.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // A search is the dearest read there is: more than SEARCH_RATE answers 429 with Retry-After
    const tooFast = rateRefusal("search", user.id, SEARCH_RATE);
    if (tooFast) return tooFast;

    const { id: serverId } = await context.params;

    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    const parsed = searchParamsSchema.safeParse(searchInput(new URL(req.url).searchParams));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
    }
    const { q, from, channel, before, after, cursor: cursorParam } = parsed.data;

    const cursor = cursorParam ? decodeCursor(cursorParam) : null;
    if (cursorParam && !cursor) {
      return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
    }

    const query = parseQuery(q);
    if (!query) {
      return NextResponse.json({ results: [], nextCursor: null });
    }

    const channelIds = await readableChannelIds(user.id, serverId);
    const rows = await searchRows(prisma, { serverId, channelIds, query, from, channelId: channel, before, after, cursor });
    const page = rows.slice(0, SEARCH_PAGE_SIZE);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > SEARCH_PAGE_SIZE && last ? encodeCursor({ sentAt: last.sentAt, sequence: last.sequence, id: last.id }) : null;

    const [messages, channels] = await Promise.all([
      prisma.message.findMany({ where: { id: { in: page.map((row) => row.id) }, serverId, channelId: { in: channelIds } }, include: messageWithAuthor }),
      prisma.channel.findMany({ where: { serverId, id: { in: channelIds } }, select: { id: true, name: true } }),
    ]);
    const byId = new Map(messages.map((message) => [message.id, message]));
    const channelById = new Map(channels.map((c) => [c.id, c]));

    const results = page.flatMap((row) => {
      const message = byId.get(row.id);
      const channelOfMessage = message && channelById.get(message.channelId);
      // A message deleted between the two queries is no hit any more
      if (!message || !channelOfMessage) return [];
      return [{ message: toPublicMessage(message), channel: channelOfMessage, snippet: markCuts(toSnippetParts(row.snippet), message.content) }];
    });

    // A hit written by a person the caller has blocked is marked like the same message in the channel's list
    const marked = await markBlockedAuthors(user.id, results.map((result) => result.message));
    return NextResponse.json({ results: results.map((result, i) => ({ ...result, message: marked[i] })), nextCursor });
  } catch (error) {
    console.error("GET /api/servers/[id]/search error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
