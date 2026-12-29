// A small in-memory stand-in for the parts of the database the unread and mention routes touch: members, channels (public
// or private, with the members listed on a private one), messages with their mentions, and the read markers. It evaluates the same `where` objects the app sends, so a test
// of a route checks the rule itself (who wrote the message, what the marker says) and the shape of a query follows from it.
import { vi } from "vitest";
import { createFakeModeration } from "./fake-moderation-db";

type Row = Record<string, unknown>;

/** How a where on `replyTo` finds the message a reply answers: set by the database being built, since a row alone cannot say. */
let findReplyTarget: (id: string) => { member: { userId: string } | null } | null = () => null;

/** Whether a message row satisfies a where object of the shapes the app uses. */
export function matches(where: unknown, row: Row): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Row).every(([key, condition]) => {
    if (key === "AND") return (condition as unknown[]).every((c) => matches(c, row));
    if (key === "OR") return (condition as unknown[]).some((c) => matches(c, row));
    if (key === "replyTo") {
      // Messages whose original was written by this person: { replyTo: { member: { userId } } }
      const wanted = (condition as { member: { userId: string } }).member.userId;
      const original = row.replyToId ? findReplyTarget(row.replyToId as string) : null;
      return original?.member?.userId === wanted;
    }
    if (key === "member" && row[key] !== null && typeof row[key] === "object" && typeof condition === "object") {
      return matches(condition, row[key] as Row);
    }
    if (key === "mentions") {
      const wanted = (condition as { some: { userId: string } }).some.userId;
      return (row.mentions as { userId: string }[]).some((m) => m.userId === wanted);
    }
    const value = row[key];
    if (condition === null) return value === null;
    if (condition instanceof Date) return (value as Date).getTime() === condition.getTime();
    if (typeof condition === "object") {
      const c = condition as { gt?: Date; lt?: Date; not?: unknown; in?: unknown[]; notIn?: unknown[] };
      if (c.in !== undefined) return c.in.includes(value);
      if (c.notIn !== undefined) return !c.notIn.includes(value);
      if (c.gt !== undefined) return (value as Date).getTime() > c.gt.getTime();
      if (c.lt !== undefined) return (value as Date).getTime() < c.lt.getTime();
      if (c.not !== undefined) return value !== c.not;
      throw new Error(`fake db: unsupported condition on ${key}`);
    }
    return value === condition;
  });
}

export interface FakeUser {
  id: string;
  name: string;
  email: string;
}

export function createFakeChatDb() {
  const users: FakeUser[] = [];
  const members: { id: string; userId: string; serverId: string; role: string; createdAt: Date }[] = [];
  const channels: { id: string; serverId: string; name: string; position: number; createdAt: Date; isPrivate: boolean }[] = [];
  const channelMembers: { channelId: string; memberId: string }[] = [];
  const messages: Row[] = [];
  const serverNames = new Map<string, string>();
  const settings: { id: string; memberId: string; channelId: string | null; level: string }[] = [];
  const reads: { id: string; memberId: string; channelId: string; lastReadAt: Date; updatedAt: Date }[] = [];
  let clock = Date.UTC(2026, 11, 14, 9, 0, 0);
  let nextId = 1;

  /** Every call moves the database clock a second on, so createdAt is always server-set and strictly increasing. */
  const tick = () => new Date((clock += 1000));
  const memberWithUser = (m: (typeof members)[number]) => ({ ...m, user: users.find((u) => u.id === m.userId)! });

  const moderation = createFakeModeration();
  findReplyTarget = (id) => {
    const original = messages.find((m) => m.id === id);
    const member = original ? members.find((m) => m.id === original.memberId) : undefined;
    return original ? { member: member ? { userId: member.userId } : null } : null;
  };

  const prisma = {
    ...moderation.models,
    // A server that is not switched to end-to-end encryption: the plaintext routes ask (src/lib/legacy-cutover.ts)
    server: { findUnique: vi.fn(async () => ({ e2eeEnabledAt: null })) },
    member: {
      findMany: vi.fn(async ({ where }: { where: Row }) => members.filter((m) => matches(where, m as Row))),
      findFirst: vi.fn(async ({ where }: { where: Row }) => members.find((m) => matches(where, m as Row)) ?? null),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const member = members.find((m) => m.id === where.id);
        if (!member) return null;
        return {
          ...member,
          reads: reads.filter((r) => r.memberId === member.id).map((r) => ({ channelId: r.channelId, lastReadAt: r.lastReadAt })),
          notifications: settings.filter((row) => row.memberId === member.id).map((row) => ({ channelId: row.channelId, level: row.level })),
          // The channels come with whether they are private and whether this person is listed, as the select asks
          server: {
            channels: channels
              .filter((c) => c.serverId === member.serverId)
              .map((c) => ({
                id: c.id,
                isPrivate: c.isPrivate,
                members: channelMembers.filter((cm) => cm.channelId === c.id && cm.memberId === member.id).map((cm) => ({ memberId: cm.memberId })),
              })),
          },
        };
      }),
    },
    channel: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; serverId?: string } }) => {
        const channel = channels.find((c) => c.id === where.id && (where.serverId === undefined || c.serverId === where.serverId));
        return channel ? { ...channel, server: { name: serverNames.get(channel.serverId) ?? channel.serverId } } : null;
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const channel = channels.find((c) => c.id === where.id);
        if (!channel) return null;
        const listed = channelMembers.filter((cm) => cm.channelId === channel.id).map((cm) => ({ member: { userId: members.find((m) => m.id === cm.memberId)!.userId } }));
        return { ...channel, members: listed };
      }),
      findMany: vi.fn(async ({ where, select, include }: { where: { serverId: string }; select?: Row; include?: Row }) => {
        const asked = ((select?.members ?? include?.members) as { where?: { memberId?: string } } | undefined)?.where?.memberId;
        return channels
          .filter((c) => c.serverId === where.serverId)
          .map((c) => ({ ...c, members: channelMembers.filter((cm) => cm.channelId === c.id && (asked === undefined || cm.memberId === asked)).map((cm) => ({ memberId: cm.memberId })) }));
      }),
    },
    channelMember: {
      findMany: vi.fn(async ({ where }: { where: { channelId: string } }) => channelMembers.filter((cm) => cm.channelId === where.channelId).map((cm) => ({ memberId: cm.memberId }))),
      findUnique: vi.fn(async ({ where }: { where: { channelId_memberId: { channelId: string; memberId: string } } }) =>
        channelMembers.find((cm) => cm.channelId === where.channelId_memberId.channelId && cm.memberId === where.channelId_memberId.memberId) ?? null,
      ),
    },
    user: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => users.filter((u) => where.id.in.includes(u.id))),
    },
    message: {
      findUnique: vi.fn(async ({ where }: { where: { clientId: string } }) => {
        const found = messages.find((m) => m.clientId === where.clientId);
        return found ? withAuthor(found) : null;
      }),
      findFirst: vi.fn(async ({ where }: { where: Row }) => messages.find((m) => matches(where, m)) ?? null),
      create: vi.fn(async ({ data }: { data: Row & { mentions?: { create: { userId: string }[] } } }) => {
        const message = { id: `msg-${nextId++}`, status: "SENT", ...data, mentions: data.mentions?.create ?? [], createdAt: tick() };
        messages.push(message);
        return withAuthor(message);
      }),
      groupBy: vi.fn(async ({ where }: { by: string[]; where: unknown }) => {
        const counts = new Map<string, number>();
        for (const message of messages.filter((m) => matches(where, m))) {
          const channelId = message.channelId as string;
          counts.set(channelId, (counts.get(channelId) ?? 0) + 1);
        }
        return [...counts].map(([channelId, count]) => ({ channelId, _count: { _all: count } }));
      }),
    },
    notificationSetting: {
      findMany: vi.fn(async ({ where }: { where: Row }) =>
        settings
          .map((row) => {
            const member = members.find((m) => m.id === row.memberId);
            return { ...row, member: { userId: member?.userId, serverId: member?.serverId } };
          })
          .filter((row) => matches(where, row as Row)),
      ),
      findFirst: vi.fn(async ({ where }: { where: Row }) => settings.find((row) => matches(where, row as Row)) ?? null),
      create: vi.fn(async ({ data }: { data: { memberId: string; channelId: string | null; level: string } }) => {
        const row = { id: `setting-${nextId++}`, ...data };
        settings.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: { level: string } }) => {
        const row = settings.find((r) => r.id === where.id)!;
        row.level = data.level;
        return row;
      }),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        const doomed = settings.filter((row) => matches(where, row as Row));
        for (const row of doomed) settings.splice(settings.indexOf(row), 1);
        return { count: doomed.length };
      }),
      createMany: vi.fn(async ({ data }: { data: { memberId: string; channelId: string | null; level: string }[] }) => {
        for (const row of data) {
          if (!settings.some((s) => s.memberId === row.memberId && s.channelId === row.channelId)) settings.push({ id: `setting-${nextId++}`, ...row });
        }
        return { count: data.length };
      }),
    },
    channelRead: {
      // As Prisma runs an upsert with an empty update: it looks first and inserts after, so two at once can both find
      // nothing and the second insert meets the unique index
      upsert: vi.fn(async ({ create }: { create: { memberId: string; channelId: string; lastReadAt: Date } }) => {
        const taken = () => reads.some((r) => r.memberId === create.memberId && r.channelId === create.channelId);
        if (taken()) return;
        await Promise.resolve();
        if (taken()) throw Object.assign(new Error("Unique constraint failed on the fields: (`memberId`,`channelId`)"), { code: "P2002" });
        reads.push({ id: `read-${nextId++}`, ...create, updatedAt: new Date() });
      }),
      // One INSERT ... ON CONFLICT DO NOTHING: a row that is already there is skipped, however many ask at once
      createMany: vi.fn(async ({ data, skipDuplicates }: { data: { memberId: string; channelId: string; lastReadAt: Date }[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const row of data) {
          if (reads.some((r) => r.memberId === row.memberId && r.channelId === row.channelId)) {
            if (skipDuplicates) continue;
            throw Object.assign(new Error("Unique constraint failed on the fields: (`memberId`,`channelId`)"), { code: "P2002" });
          }
          reads.push({ id: `read-${nextId++}`, ...row, updatedAt: new Date() });
          count++;
        }
        return { count };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { memberId: string; channelId: string; lastReadAt: { lt: Date } }; data: { lastReadAt: Date } }) => {
        const row = reads.find((r) => r.memberId === where.memberId && r.channelId === where.channelId && r.lastReadAt < where.lastReadAt.lt);
        if (row) row.lastReadAt = data.lastReadAt;
        return { count: row ? 1 : 0 };
      }),
      findUnique: vi.fn(async ({ where }: { where: { memberId_channelId: { memberId: string; channelId: string } } }) =>
        reads.find((r) => r.memberId === where.memberId_channelId.memberId && r.channelId === where.memberId_channelId.channelId) ?? null,
      ),
    },
  };

  function withAuthor(message: Row) {
    const member = members.find((m) => m.id === message.memberId);
    const author = users.find((u) => u.id === message.authorUserId);
    // A reply carries the message it answers, with its author, as the route's include asks
    const original = message.replyToId ? messages.find((m) => m.id === message.replyToId) : undefined;
    const originalMember = original ? members.find((m) => m.id === original.memberId) : undefined;
    const originalAuthor = original ? users.find((u) => u.id === original.authorUserId) : undefined;
    return {
      ...message,
      member: member ? memberWithUser(member) : null,
      author: author ?? null,
      replyTo: original
        ? { id: original.id, content: original.content, author: originalAuthor ?? null, member: originalMember ? memberWithUser(originalMember) : null }
        : null,
    };
  }

  return {
    moderation,
    prisma,
    users,
    members,
    channels,
    channelMembers,
    messages,
    reads,
    settings,
    addUser(id: string, name: string) {
      users.push({ id, name, email: `${id}@example.test` });
    },
    /** The name a server has, for what reads it through a channel (it is the server's id until set). */
    nameServer(serverId: string, name: string) {
      serverNames.set(serverId, name);
    },
    addChannel(id: string, serverId: string, name = id, options: { isPrivate?: boolean } = {}) {
      channels.push({ id, serverId, name, position: channels.length, createdAt: tick(), isPrivate: options.isPrivate ?? false });
    },
    /** Put a member on the list of a private channel. */
    listOn(channelId: string, memberId: string) {
      channelMembers.push({ channelId, memberId });
    },
    /** The membership begins now: its createdAt is on the database clock. */
    join(userId: string, serverId: string, role = "GUEST") {
      const member = { id: `member-${userId}-${serverId}`, userId, serverId, role, createdAt: tick() };
      members.push(member);
      return member;
    },
    /** Put a message into the table as the database would: created now, by a member or by nobody. */
    post(channelId: string, memberId: string | null, content: string, mentionedUserIds: string[] = [], replyToId: string | null = null) {
      const channel = channels.find((c) => c.id === channelId)!;
      const message = {
        id: `msg-${nextId++}`,
        clientId: `client-${nextId}`,
        status: "SENT",
        content,
        sentAt: tick(),
        sequence: 1,
        memberId,
        serverId: channel.serverId,
        channelId,
        mentions: mentionedUserIds.map((userId) => ({ userId })),
        replyToId,
        createdAt: tick(),
      };
      messages.push(message);
      return message as typeof message & { createdAt: Date };
    },
    /** A person's notification setting: for a channel, or for the server's default with a null channel. */
    setLevel(memberId: string, channelId: string | null, level: string) {
      settings.push({ id: `setting-${nextId++}`, memberId, channelId, level });
    },
    tick,
  };
}
