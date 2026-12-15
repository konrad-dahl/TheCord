// An in-memory stand-in for the tables the search route and the "around" read touch: servers' members, channels and
// messages, with the real rbac.ts on top. The search itself is Postgres full-text search, which a fake cannot run;
// `searchRowsLike` below does what the SQL does (the 'simple' configuration: lowercase words, every word of the query
// present, the last one as a prefix, mention tokens left out, newest first, the cursor, the filters) so the route's own
// work can be tested: membership, parsing, paging, the public shape and the snippet.
import { vi } from "vitest";
import { createFakeModeration } from "./fake-moderation-db";
import { MARK_END, MARK_START, SEARCH_PAGE_SIZE } from "@/lib/search";
import type { SearchFilters, SearchRow } from "@/lib/search-db";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const time = (value: unknown) => (value instanceof Date ? value.getTime() : (value as number | string));

/** Whether a row satisfies the where objects the app sends: equality, in, lt, gt, OR and AND. */
function matches(where: Row, row: Row): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Row[]).some((c) => matches(c, row));
    if (key === "AND") return (condition as Row[]).every((c) => matches(c, row));
    const value = row[key];
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      const c = condition as { in?: unknown[]; lt?: unknown; gt?: unknown };
      if (c.in) return c.in.includes(value);
      if (c.lt !== undefined) return time(value) < time(c.lt);
      if (c.gt !== undefined) return time(value) > time(c.gt);
      throw new Error(`fake db: unsupported condition on ${key}`);
    }
    return time(value) === time(condition);
  });
}

function sorted(rows: Row[], orderBy: Row[]): Row[] {
  return [...rows].sort((a, b) => {
    for (const order of orderBy) {
      const [field, direction] = Object.entries(order)[0] as [string, "asc" | "desc"];
      const x = time(a[field]);
      const y = time(b[field]);
      if (x === y) continue;
      return (x < y ? -1 : 1) * (direction === "asc" ? 1 : -1);
    }
    return 0;
  });
}

export function createFakeSearchDb() {
  const users: Row[] = [];
  const members: Row[] = [];
  const channels: Row[] = [];
  const channelMembers: { channelId: string; memberId: string }[] = [];
  const messages: Row[] = [];
  let nextId = 1;
  let clock = Date.UTC(2026, 11, 1, 9, 0, 0);

  const userOf = (id: string) => users.find((u) => u.id === id);
  const withIncludes = (row: Row) => {
    const member = members.find((m) => m.id === row.memberId);
    const author = users.find((u) => u.id === row.authorUserId);
    return { ...row, member: member ? { ...member, user: userOf(member.userId) } : null, author: author ? userOf(author.id) : null, replyTo: null, reactions: [] };
  };

  const moderation = createFakeModeration();

  const prisma = {
    // A member who has read nothing yet has no marker row
    channelRead: { findUnique: vi.fn(async () => null) },
    ...moderation.models,
    member: {
      findFirst: vi.fn(async ({ where }: { where: { userId: string; serverId: string } }) => {
        const member = members.find((m) => m.userId === where.userId && m.serverId === where.serverId);
        return member ? { ...member, server: { id: member.serverId }, user: userOf(member.userId) } : null;
      }),
    },
    server: { findUnique: vi.fn(async () => ({ isRestricted: false })) },
    channel: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => channels.find((c) => matches(where, c)) ?? null),
      // A channel comes with whether it is private and, when asked, whether this person is listed on it
      findMany: vi.fn(async ({ where, select }: { where: Row; select?: Row }) => {
        const asked = (select?.members as { where?: { memberId?: string } } | undefined)?.where?.memberId;
        // A query that asks for no more than the name gets no more than the name, as the database answers it
        if (!select?.isPrivate) return channels.filter((c) => matches(where, c)).map(({ id, name }) => ({ id, name }));
        return channels
          .filter((c) => matches(where, c))
          .map((c) => ({
            id: c.id,
            name: c.name,
            isPrivate: c.isPrivate,
            members: channelMembers.filter((cm) => cm.channelId === c.id && (asked === undefined || cm.memberId === asked)).map((cm) => ({ memberId: cm.memberId })),
          }));
      }),
    },
    channelMember: {
      findUnique: vi.fn(async ({ where }: { where: { channelId_memberId: { channelId: string; memberId: string } } }) =>
        channelMembers.find((cm) => cm.channelId === where.channelId_memberId.channelId && cm.memberId === where.channelId_memberId.memberId) ?? null,
      ),
    },
    message: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const found = messages.find((m) => matches(where, m));
        return found ? withIncludes(found) : null;
      }),
      findMany: vi.fn(async ({ where, orderBy, take }: { where: Row; orderBy?: Row[]; take?: number }) => {
        const found = messages.filter((m) => matches(where, m));
        return (orderBy ? sorted(found, orderBy) : found).slice(0, take).map(withIncludes);
      }),
    },
  };

  /** A word as the 'simple' configuration indexes it: lowercase letters and digits. */
  const words = (text: string) =>
    text
      .replace(/<@[A-Za-z0-9_-]{1,64}>/g, " ")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);

  /** What the SQL does for one page: the filters, the full-text match, newest first, one row more than a page. */
  const searchRowsLike = vi.fn(async (_db: unknown, f: SearchFilters): Promise<SearchRow[]> => {
    const head = words(f.query.head);
    const tail = f.query.tail.replace(/^'|':\*$/g, "");
    const found = messages
      .filter((m) => m.serverId === f.serverId)
      .filter((m) => f.channelIds.includes(m.channelId))
      .filter((m) => {
        const tokens = words(m.content);
        return head.every((w) => tokens.includes(w)) && tokens.some((t) => t.startsWith(tail));
      })
      .filter((m) => !f.from || m.authorUserId === f.from)
      .filter((m) => !f.channelId || m.channelId === f.channelId)
      .filter((m) => !f.before || m.sentAt.getTime() < f.before.getTime())
      .filter((m) => !f.after || m.sentAt.getTime() >= f.after.getTime());
    const ordered = sorted(found, [{ sentAt: "desc" }, { sequence: "desc" }, { id: "desc" }]).filter(
      (m) =>
        !f.cursor ||
        m.sentAt.getTime() < f.cursor.sentAt.getTime() ||
        (m.sentAt.getTime() === f.cursor.sentAt.getTime() && (m.sequence < f.cursor.sequence || (m.sequence === f.cursor.sequence && m.id < f.cursor.id))),
    );
    const wanted = [...head, tail];
    return ordered.slice(0, SEARCH_PAGE_SIZE + 1).map((m) => {
      // ts_headline cuts the text and wraps what matched; it does not escape anything
      const text = (m.content as string).replace(/<@[A-Za-z0-9_-]{1,64}>/g, "").replace(/\s+/g, " ").trim();
      const snippet = text.replace(/[\p{L}\p{N}]+/gu, (word) =>
        wanted.some((w, i) => (i === wanted.length - 1 ? word.toLowerCase().startsWith(w) : word.toLowerCase() === w))
          ? `${MARK_START}${word}${MARK_END}`
          : word,
      );
      return { id: m.id, sentAt: m.sentAt, sequence: m.sequence, snippet };
    });
  });

  return {
    moderation,
    prisma,
    users,
    members,
    channels,
    channelMembers,
    messages,
    searchRowsLike,
    reset() {
      for (const table of [users, members, channels, channelMembers, messages]) table.length = 0;
      searchRowsLike.mockClear();
    },
    addUser(id: string, name: string | null = id) {
      users.push({ id, name, email: `${id}@example.test` });
    },
    addChannel(id: string, serverId: string, name = id, options: { isPrivate?: boolean } = {}) {
      channels.push({ id, serverId, name, position: channels.length, isPrivate: options.isPrivate ?? false });
    },
    /** Put a member (by user id and server) on the list of a private channel. */
    listOn(channelId: string, userId: string) {
      const channel = channels.find((c) => c.id === channelId)!;
      const member = members.find((m) => m.userId === userId && m.serverId === channel.serverId)!;
      channelMembers.push({ channelId, memberId: member.id });
    },
    join(userId: string, serverId: string, role = "GUEST") {
      members.push({ id: `member-${userId}-${serverId}`, userId, serverId, role, createdAt: new Date(clock) });
    },
    /** A kick or a ban: the membership goes and the database sets memberId to null on its messages. The account stays, and so does authorUserId. */
    remove(userId: string, serverId: string) {
      const gone = members.find((m) => m.userId === userId && m.serverId === serverId)!;
      members.splice(members.indexOf(gone), 1);
      for (const message of messages) if (message.memberId === gone.id) message.memberId = null;
    },
    /** The account is deleted: its memberships go, and the database sets memberId and authorUserId to null on its messages. */
    deleteAccount(userId: string) {
      for (const m of members.filter((x) => x.userId === userId)) this.remove(userId, m.serverId);
      users.splice(users.findIndex((u) => u.id === userId), 1);
      for (const message of messages) if (message.authorUserId === userId) message.authorUserId = null;
    },
    /** A message written by a member (null: the account is gone). `at` is minutes after 2026-12-01 09:00 UTC. */
    post(channelId: string, userId: string | null, content: string, at?: number) {
      const channel = channels.find((c) => c.id === channelId)!;
      const member = members.find((m) => m.userId === userId && m.serverId === channel.serverId);
      const sentAt = new Date(at === undefined ? (clock += 60_000) : Date.UTC(2026, 11, 1, 9, 0) + at * 60_000);
      const message = {
        id: `msg-${String(nextId++).padStart(4, "0")}`,
        clientId: `client-${nextId}`,
        status: "SENT",
        content,
        sentAt,
        sequence: 1,
        memberId: member?.id ?? null,
        authorUserId: userId,
        serverId: channel.serverId,
        channelId,
        replyToId: null,
        replyToDeleted: false,
        editedAt: null,
        createdAt: sentAt,
      };
      messages.push(message);
      return message;
    },
  };
}
