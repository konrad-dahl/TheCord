// An in-memory stand-in for the tables the reply, reaction and edit routes touch: users, servers, members, channels,
// messages and reactions. Unlike fake-chat-db.ts it sits under the real rbac.ts (canPost and getServerMember run
// as the app runs them), and it keeps the database's own rules: a deleted message takes its reactions with it and sets
// its replies' replyToId to null, and (messageId, userId, emoji) is unique.
import { vi } from "vitest";
import { createAccountRecords } from "./fake-account-records";
import { createFakeModeration } from "./fake-moderation-db";
import { createChannelAccessModels, whereMatches, type ChannelMemberRow } from "./fake-channel-access";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function createFakeSocialDb() {
  const users: Row[] = [];
  const servers: Row[] = [];
  const members: Row[] = [];
  const channels: Row[] = [];
  const channelMembers: ChannelMemberRow[] = [];
  const messages: Row[] = [];
  const reactions: Row[] = [];
  const edits: Row[] = [];
  let nextId = 1;
  let clock = Date.UTC(2026, 11, 14, 9, 0, 0);
  const tick = () => new Date((clock += 1000));

  const userOf = (id: string) => users.find((u) => u.id === id);
  const memberWithUser = (m: Row | undefined) => (m ? { ...m, user: userOf(m.userId) } : null);

  /** The relations a query asks for with `include`, drawn from the tables. */
  const withIncludes = (row: Row) => ({
    ...row,
    member: memberWithUser(members.find((m) => m.id === row.memberId)),
    replyTo: row.replyToId
      ? (() => {
          const original = messages.find((m) => m.id === row.replyToId)!;
          return { id: original.id, content: original.content, member: memberWithUser(members.find((m) => m.id === original.memberId)) };
        })()
      : null,
    reactions: reactions
      .filter((r) => r.messageId === row.id)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((r) => ({ ...r, user: userOf(r.userId) })),
  });

  const moderation = createFakeModeration();

  const prisma = {
    // A member who has read nothing yet has no marker row
    channelRead: { findUnique: vi.fn(async () => null) },
    ...moderation.models,
    ...createAccountRecords().models,
    member: {
      findFirst: vi.fn(async ({ where }: { where: { userId: string; serverId: string } }) => {
        const member = members.find((m) => m.userId === where.userId && m.serverId === where.serverId);
        return member ? { ...member, server: servers.find((s) => s.id === member.serverId), user: userOf(member.userId) } : null;
      }),
      findMany: vi.fn(async ({ where }: { where: Row }) => members.filter((m) => whereMatches(where, m))),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const member = members.find((m) => m.id === where.id);
        return member ? { ...member, user: userOf(member.userId) } : null;
      }),
      // A removed membership leaves its messages without an author (ON DELETE SET NULL)
      // The where may also name the person and exclude a role (a person leaving their own row, never the owner's)
      deleteMany: vi.fn(async ({ where }: { where: { id: string; serverId: string; userId?: string; role?: { not: string } } }) => {
        const index = members.findIndex(
          (m) =>
            m.id === where.id &&
            m.serverId === where.serverId &&
            (where.userId === undefined || m.userId === where.userId) &&
            (where.role?.not === undefined || m.role !== where.role.not),
        );
        if (index === -1) return { count: 0 };
        const [gone] = members.splice(index, 1);
        for (const m of messages) if (m.memberId === gone.id) m.memberId = null;
        for (let i = channelMembers.length - 1; i >= 0; i--) if (channelMembers[i].memberId === gone.id) channelMembers.splice(i, 1);
        return { count: 1 };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const hit = members.filter((m) => whereMatches(where, m));
        for (const m of hit) Object.assign(m, data);
        return { count: hit.length };
      }),
    },
    server: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => servers.find((s) => s.id === where.id) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const hit = servers.filter((s) => whereMatches(where, s));
        for (const s of hit) Object.assign(s, data);
        return { count: hit.length };
      }),
      // The servers a person owns that have other members (the guard of an account delete)
      findMany: vi.fn(async ({ where }: { where: { ownerId: string } }) =>
        servers
          .filter((s) => s.ownerId === where.ownerId)
          .map((s) => ({ id: s.id, name: s.name, _count: { members: members.filter((m) => m.serverId === s.id && m.userId !== where.ownerId).length } }))
          .filter((s) => s._count.members > 0),
      ),
    },
    ...createChannelAccessModels({ channels, members, channelMembers }),
    message: {
      findFirst: vi.fn(async ({ where }: { where: Row }) =>
        messages.find((m) => Object.entries(where).every(([key, value]) => m[key] === value)) ?? null,
      ),
      findUnique: vi.fn(async ({ where }: { where: { clientId?: string; id?: string } }) => {
        const found = messages.find((m) => (where.clientId ? m.clientId === where.clientId : m.id === where.id));
        return found ? withIncludes(found) : null;
      }),
      count: vi.fn(async ({ where }: { where: Row }) => messages.filter((m) => whereMatches(where, m)).length),
      findMany: vi.fn(async ({ where, take, orderBy }: { where: Row; take: number; orderBy?: Row[] }) =>
        messages
          // The channel's messages, or its pins when the query asks for them (the other conditions are not evaluated here)
          .filter((m) => m.channelId === where.channelId && (where.pinnedAt === undefined || whereMatches({ pinnedAt: where.pinnedAt }, m)))
          // The list of pins is the one query that asks for the newest pin first
          .sort((a, b) =>
            orderBy?.[0]?.pinnedAt === "desc"
              ? (b.pinnedAt?.getTime() ?? 0) - (a.pinnedAt?.getTime() ?? 0)
              : b.sentAt.getTime() - a.sentAt.getTime() || b.sequence - a.sequence,
          )
          .slice(0, take)
          .map(withIncludes),
      ),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const { mentions: _mentions, ...columns } = data; // eslint-disable-line @typescript-eslint/no-unused-vars
        const message = {
          id: `msg-${nextId++}`,
          status: "SENT",
          replyToId: null,
          replyToDeleted: false,
          editedAt: null,
          pinnedAt: null,
          ...columns,
          createdAt: tick(),
        };
        messages.push(message);
        return withIncludes(message);
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const message = messages.find((m) => m.id === where.id)!;
        if (data.content !== undefined) message.content = data.content;
        if (data.editedAt !== undefined) message.editedAt = data.editedAt;
        return withIncludes(message);
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const hit = messages.filter((m) => whereMatches(where, m));
        for (const m of hit) Object.assign(m, data);
        return { count: hit.length };
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const index = messages.findIndex((m) => m.id === where.id);
        const gone = withIncludes(messages[index]);
        messages.splice(index, 1);
        // ON DELETE CASCADE for the reactions, ON DELETE SET NULL for the replies
        for (let i = reactions.length - 1; i >= 0; i--) if (reactions[i].messageId === where.id) reactions.splice(i, 1);
        for (const m of messages) if (m.replyToId === where.id) m.replyToId = null;
        return gone;
      }),
    },
    // The earlier texts of a message that was edited while a report of it was open
    messageEdit: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = { id: `edit-${nextId++}`, createdAt: tick(), ...data };
        edits.push(row);
        return row;
      }),
      findMany: vi.fn(async ({ where }: { where: { messageId: string } }) => edits.filter((e) => e.messageId === where.messageId)),
    },
    reaction: {
      findUnique: vi.fn(async ({ where }: { where: { messageId_userId_emoji: { messageId: string; userId: string; emoji: string } } }) => {
        const key = where.messageId_userId_emoji;
        return reactions.find((r) => r.messageId === key.messageId && r.userId === key.userId && r.emoji === key.emoji) ?? null;
      }),
      groupBy: vi.fn(async ({ where }: { where: { messageId: string } }) =>
        [...new Set(reactions.filter((r) => r.messageId === where.messageId).map((r) => r.emoji))].map((emoji) => ({ emoji })),
      ),
      create: vi.fn(async ({ data }: { data: { messageId: string; userId: string; emoji: string } }) => {
        if (reactions.some((r) => r.messageId === data.messageId && r.userId === data.userId && r.emoji === data.emoji)) {
          throw new Error("Unique constraint failed on (messageId, userId, emoji)");
        }
        const row = { id: `reaction-${nextId++}`, ...data, createdAt: tick() };
        reactions.push(row);
        return row;
      }),
      deleteMany: vi.fn(async ({ where }: { where: { messageId: string; userId: string; emoji: string } }) => {
        let count = 0;
        for (let i = reactions.length - 1; i >= 0; i--) {
          const r = reactions[i];
          if (r.messageId === where.messageId && r.userId === where.userId && r.emoji === where.emoji) {
            reactions.splice(i, 1);
            count++;
          }
        }
        return { count };
      }),
    },
    $queryRaw: vi.fn(async () => []),
    // A transaction that throws leaves what it touched as it was: the tables it writes are put back
    $transaction: vi.fn(async (work: unknown) => {
      if (typeof work !== "function") return Promise.all(work as Promise<unknown>[]);
      const saved = [members, servers, moderation.audit, messages, edits].map((rows) => rows.map((row) => ({ ...row })));
      try {
        return await (work as (tx: unknown) => Promise<unknown>)(prisma);
      } catch (error) {
        [members, servers, moderation.audit, messages, edits].forEach((rows, i) => rows.splice(0, rows.length, ...saved[i]));
        throw error;
      }
    }),
  };

  return {
    moderation,
    prisma,
    users,
    servers,
    members,
    channels,
    channelMembers,
    messages,
    reactions,
    edits,
    reset() {
      for (const table of [users, servers, members, channels, channelMembers, messages, reactions, edits, moderation.timeouts, moderation.bans, moderation.audit]) table.length = 0;
    },
    addUser(id: string, name: string | null = id) {
      users.push({ id, name, email: `${id}@example.test` });
    },
    addServer(id: string, ownerId: string, isRestricted = false) {
      servers.push({ id, ownerId, isRestricted, name: id });
    },
    addChannel(id: string, serverId: string, options: { isPrivate?: boolean } = {}) {
      channels.push({ id, serverId, name: id, position: channels.length, createdAt: tick(), isPrivate: options.isPrivate ?? false });
    },
    /** Put a member (by user id) on the list of a private channel. */
    listOn(channelId: string, userId: string) {
      const channel = channels.find((c) => c.id === channelId)!;
      const member = members.find((m) => m.userId === userId && m.serverId === channel.serverId)!;
      channelMembers.push({ channelId, memberId: member.id });
    },
    join(userId: string, serverId: string, role = "GUEST") {
      members.push({ id: `member-${userId}-${serverId}`, userId, serverId, role, createdAt: tick() });
    },
    /** A message as the database holds it, written by a member now. */
    post(channelId: string, userId: string | null, content: string, extra: Row = {}) {
      const channel = channels.find((c) => c.id === channelId)!;
      const member = members.find((m) => m.userId === userId && m.serverId === channel.serverId);
      const message = {
        id: `msg-${nextId++}`,
        clientId: crypto.randomUUID(),
        status: "SENT",
        content,
        sentAt: tick(),
        sequence: 1,
        memberId: member?.id ?? null,
        authorUserId: userId,
        serverId: channel.serverId,
        channelId,
        replyToId: null,
        replyToDeleted: false,
        editedAt: null,
        pinnedAt: null,
        createdAt: tick(),
        ...extra,
      };
      messages.push(message);
      return message;
    },
  };
}
