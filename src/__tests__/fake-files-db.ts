// An in-memory stand-in for the tables the file routes touch: users, servers, members, channels, messages, conversations,
// direct messages and attachments. It sits under the real rbac.ts and direct.ts, so who may read a file is decided by the
// code the app runs, and it keeps the database's own rules where the routes depend on them: a deleted message,
// channel, server, conversation or account takes the rows of its files with it (ON DELETE CASCADE), and an update that
// claims a file matches only a file that is still on no message. The bytes are not here; the tests use a real temporary
// folder for them.
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { expect, vi } from "vitest";
import { createAccountRecords } from "./fake-account-records";
import { createFakeModeration } from "./fake-moderation-db";
import { createChannelAccessModels, type ChannelMemberRow } from "./fake-channel-access";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * What the database does to an encrypted group when the channel it points at through `field` is deleted, as
 * prisma/schema.prisma declares it, so the fake follows the schema and not its own idea of it.
 */
function onChannelDelete(field: "channelId" | "closedChannelId"): string | null {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const group = schema.slice(schema.indexOf("model E2eeGroup {"), schema.indexOf("model E2eeGroupMember {"));
  return group.match(new RegExp(`Channel\\?[^\\n]*fields: \\[${field}\\][^\\n]*onDelete: (\\w+)`))?.[1] ?? null;
}

export function createFakeFilesDb() {
  const users: Row[] = [];
  const servers: Row[] = [];
  const members: Row[] = [];
  const channels: Row[] = [];
  const channelMembers: ChannelMemberRow[] = [];
  const messages: Row[] = [];
  const conversations: Row[] = [];
  const directMessages: Row[] = [];
  const attachments: Row[] = [];
  // The conversations bound to an encrypted group (E2eeDirect); rows are { conversationId, groupId }
  const e2eeDirects: Row[] = [];
  // The encrypted groups, what they hold, and the group of a person's own devices (E2eeSelfGroup: { userId, groupId })
  const e2eeGroups: Row[] = [];
  const e2eeGroupMembers: Row[] = [];
  const e2eeCommits: Row[] = [];
  const e2eeMessages: Row[] = [];
  const e2eeSelfGroups: Row[] = [];
  const waitlistSignups: Row[] = [];
  let nextId = 1;
  // Rows start an hour before the run, so an upload is never older than the 24 h after which an unsent one is swept.
  let clock = Date.now() - 60 * 60 * 1000;
  const tick = () => new Date((clock += 1000));

  const userOf = (id: string | null) => users.find((u) => u.id === id) ?? null;
  const memberWithUser = (m: Row | undefined) => (m ? { ...m, user: userOf(m.userId) } : null);

  /** What a where object may reach through a relation, row by row: one row (or null), or the rows of a one-to-many. */
  const relations: Record<string, Record<string, (row: Row) => Row | Row[] | null>> = {
    attachment: {
      channel: (a) => channels.find((c) => c.id === a.channelId) ?? null,
      uploader: (a) => userOf(a.uploaderId),
    },
    channel: { server: (c) => servers.find((s) => s.id === c.serverId) ?? null },
    member: { server: (m) => servers.find((s) => s.id === m.serverId) ?? null },
    server: { members: (s) => members.filter((m) => m.serverId === s.id) },
  };

  function matches(table: string, row: Row, where: Row | undefined): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, condition]) => {
      if (key === "AND") return (condition as Row[]).every((c) => matches(table, row, c));
      if (key === "OR") return (condition as Row[]).some((c) => matches(table, row, c));
      const relation = relations[table]?.[key];
      if (relation) {
        const related = relation(row);
        if (Array.isArray(related)) {
          const some = (condition as { some: Row }).some;
          const nextTable = key === "members" ? "member" : key;
          return related.some((r) => matches(nextTable, r, some));
        }
        return related !== null && matches(key, related, condition as Row);
      }
      const value = row[key];
      if (condition === null) return value === null || value === undefined;
      if (condition instanceof Date) return value instanceof Date && value.getTime() === condition.getTime();
      if (typeof condition === "object") {
        const c = condition as { in?: unknown[]; lt?: Date; not?: unknown };
        if (c.in !== undefined) return c.in.includes(value);
        if (c.lt !== undefined) return (value as Date).getTime() < c.lt.getTime();
        if (c.not !== undefined) return value !== c.not;
        throw new Error(`fake db: unsupported condition on ${table}.${key}`);
      }
      return value === condition;
    });
  }

  const find = (table: string, rows: Row[], where?: Row) => rows.filter((row) => matches(table, row, where));
  const fileFields = (a: Row) => ({ id: a.id, fileName: a.fileName, contentType: a.contentType, size: a.size });

  const messageWith = (message: Row) => ({
    ...message,
    // The export reads the server and the channel of each message it finds by its author
    server: servers.find((s) => s.id === message.serverId) ?? null,
    channel: channels.find((c) => c.id === message.channelId) ?? null,
    member: memberWithUser(members.find((m) => m.id === message.memberId)),
    replyTo: null,
    reactions: [],
    attachments: attachments.filter((a) => a.messageId === message.id).sort(byCreated).map(fileFields),
  });
  const directMessageWith = (message: Row) => ({
    ...message,
    author: userOf(message.authorId),
    // The export reads the two sides of the conversation with each message
    conversation: conversationWith(message.conversationId),
    attachments: attachments.filter((a) => a.directMessageId === message.id).sort(byCreated).map(fileFields),
  });
  const conversationWith = (id: string) => {
    const conversation = conversations.find((c) => c.id === id);
    return conversation ? { ...conversation, userOne: userOf(conversation.userOneId), userTwo: userOf(conversation.userTwoId) } : null;
  };
  const byCreated = (a: Row, b: Row) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1);

  // ON DELETE CASCADE, the way the schema declares it
  const without = (rows: Row[], gone: (row: Row) => boolean) => {
    for (let i = rows.length - 1; i >= 0; i--) if (gone(rows[i])) rows.splice(i, 1);
  };
  function dropGroup(id: string) {
    without(e2eeGroups, (g) => g.id === id);
    for (const rows of [e2eeGroupMembers, e2eeCommits, e2eeMessages, e2eeDirects, e2eeSelfGroups]) without(rows, (row) => row.groupId === id);
  }
  /** A deleted channel's groups go with it or lose the link, whichever the schema says; a lost link can break the one open group a server has (its partial unique index). */
  function dropGroupsOfChannel(channelId: string) {
    for (const field of ["channelId", "closedChannelId"] as const) {
      const action = onChannelDelete(field);
      for (const group of e2eeGroups.filter((g) => g[field] === channelId)) {
        if (action === "Cascade") dropGroup(group.id);
        else if (action === "SetNull") {
          const open = (g: Row) => g !== group && g.serverId === group.serverId && g.channelId === null && g.closedAt === null;
          if (group.closedAt === null && e2eeGroups.some(open)) throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "5" });
          group[field] = null;
        }
      }
    }
  }
  function dropMessage(id: string) {
    for (let i = attachments.length - 1; i >= 0; i--) if (attachments[i].messageId === id) attachments.splice(i, 1);
    const index = messages.findIndex((m) => m.id === id);
    if (index !== -1) messages.splice(index, 1);
  }
  function dropDirectMessage(id: string) {
    for (let i = attachments.length - 1; i >= 0; i--) if (attachments[i].directMessageId === id) attachments.splice(i, 1);
    const index = directMessages.findIndex((m) => m.id === id);
    if (index !== -1) directMessages.splice(index, 1);
  }
  function dropChannel(id: string) {
    dropGroupsOfChannel(id);
    for (const m of [...messages]) if (m.channelId === id) dropMessage(m.id);
    for (let i = attachments.length - 1; i >= 0; i--) if (attachments[i].channelId === id) attachments.splice(i, 1);
    const index = channels.findIndex((c) => c.id === id);
    if (index !== -1) channels.splice(index, 1);
  }
  function dropServer(id: string) {
    for (const g of e2eeGroups.filter((group) => group.serverId === id)) dropGroup(g.id);
    for (const c of [...channels]) if (c.serverId === id) dropChannel(c.id);
    for (let i = members.length - 1; i >= 0; i--) if (members[i].serverId === id) members.splice(i, 1);
    const index = servers.findIndex((s) => s.id === id);
    if (index !== -1) servers.splice(index, 1);
  }
  function dropConversation(id: string) {
    for (const m of [...directMessages]) if (m.conversationId === id) dropDirectMessage(m.id);
    without(e2eeDirects, (d) => d.conversationId === id);
    for (let i = attachments.length - 1; i >= 0; i--) if (attachments[i].conversationId === id) attachments.splice(i, 1);
    const index = conversations.findIndex((c) => c.id === id);
    if (index !== -1) conversations.splice(index, 1);
  }
  function dropUser(id: string) {
    for (let i = attachments.length - 1; i >= 0; i--) if (attachments[i].uploaderId === id) attachments.splice(i, 1);
    without(e2eeSelfGroups, (row) => row.userId === id);
    without(e2eeGroupMembers, (row) => row.userId === id);
    for (const s of servers.filter((server) => server.ownerId === id)) dropServer(s.id);
    for (let i = members.length - 1; i >= 0; i--) if (members[i].userId === id) members.splice(i, 1);
    // ON DELETE SET NULL for a message's member (the membership is gone) and for a conversation's side
    for (const m of messages) if (!members.some((member) => member.id === m.memberId)) m.memberId = null;
    for (const m of directMessages) if (m.authorId === id) m.authorId = null;
    for (const c of conversations) {
      if (c.userOneId === id) c.userOneId = null;
      if (c.userTwoId === id) c.userTwoId = null;
    }
    const index = users.findIndex((u) => u.id === id);
    if (index !== -1) users.splice(index, 1);
  }

  const tables = () => [messages, directMessages, attachments, e2eeGroups, e2eeGroupMembers, e2eeCommits, e2eeMessages, e2eeDirects, e2eeSelfGroups];

  const moderation = createFakeModeration();

  const access = createChannelAccessModels({ channels, members, channelMembers });

  const prisma = {
    // A member who has read nothing yet has no marker row
    channelRead: { findUnique: vi.fn(async () => null) },
    ...moderation.models,
    ...createAccountRecords().models,
    member: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const member = find("member", members, where)[0];
        return member ? { ...member, server: servers.find((s) => s.id === member.serverId), user: userOf(member.userId) } : null;
      }),
      findMany: vi.fn(async ({ where }: { where: Row }) => find("member", members, where)),
    },
    server: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; iconId?: string } }) =>
        servers.find((s) => (where.iconId !== undefined ? s.iconId === where.iconId : s.id === where.id)) ?? null,
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(servers.find((s) => s.id === where.id)!, data)),
      // The servers a person owns that have other members (the guard of an account delete), and the icons of the servers a
      // person owns
      findMany: vi.fn(async ({ where }: { where: { ownerId: string; members?: unknown } }) => {
        if (where.members) {
          return servers
            .filter((s) => s.ownerId === where.ownerId)
            .map((s) => ({ id: s.id, name: s.name, nameSealed: s.nameSealed ?? null, _count: { members: members.filter((m) => m.serverId === s.id && m.userId !== where.ownerId).length } }))
            .filter((s) => s._count.members > 0);
        }
        return servers.filter((s) => s.ownerId === where.ownerId && (s as { iconId?: string | null }).iconId).map((s) => ({ iconId: (s as { iconId?: string | null }).iconId }));
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const server = servers.find((s) => s.id === where.id)!;
        dropServer(where.id);
        return server;
      }),
    },
    // The access rule's questions (a channel by id, a server's channels with a listing, the audience) come from the shared
    // models; the channel's own count and delete stay below
    ...access,
    channel: {
      ...access.channel,
      count: vi.fn(async ({ where }: { where: Row }) => find("channel", channels, where).length),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const channel = channels.find((c) => c.id === where.id)!;
        dropChannel(where.id);
        return channel;
      }),
    },
    message: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => find("message", messages, where)[0] ?? null),
      findMany: vi.fn(async ({ where, take }: { where: Row; take?: number }) =>
        find("message", messages, where)
          .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime() || b.sequence - a.sequence)
          .slice(0, take)
          .map(messageWith),
      ),
      findUnique: vi.fn(async ({ where }: { where: { clientId?: string; id?: string } }) => {
        const found = messages.find((m) => (where.clientId ? m.clientId === where.clientId : m.id === where.id));
        return found ? messageWith(found) : null;
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const { mentions: _mentions, ...columns } = data; // eslint-disable-line @typescript-eslint/no-unused-vars
        const message = { id: `msg-${nextId++}`, status: "SENT", replyToId: null, replyToDeleted: false, editedAt: null, ...columns, createdAt: tick() };
        messages.push(message);
        return messageWith(message);
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { replyToId: string }; data: Row }) => {
        const hit = messages.filter((m) => m.replyToId === where.replyToId);
        for (const m of hit) Object.assign(m, data);
        return { count: hit.length };
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const gone = messageWith(messages.find((m) => m.id === where.id)!);
        dropMessage(where.id);
        return gone;
      }),
    },
    e2eeDirect: {
      findUnique: vi.fn(async ({ where }: { where: { conversationId?: string; groupId?: string } }) =>
        e2eeDirects.find((d) => (where.conversationId !== undefined ? d.conversationId === where.conversationId : d.groupId === where.groupId)) ?? null,
      ),
    },
    e2eeGroupMember: {
      findMany: vi.fn(async ({ where }: { where: Row }) => find("e2eeGroupMember", e2eeGroupMembers, where)),
    },
    // The one delete of the groups nobody can reach: no server, no conversation, nobody's own devices, no device in it
    e2eeGroup: {
      // The groups a deleted account left are announced to their admins (announceRemovals)
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => e2eeGroups.filter((g) => where.id.in.includes(g.id) && g.closedAt === null)),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        expect(where).toEqual({ serverId: null, direct: { is: null }, self: { is: null }, members: { none: {} } });
        const linked = (rows: Row[], id: string) => rows.some((row) => row.groupId === id);
        const hit = e2eeGroups.filter((g) => g.serverId === null && !linked(e2eeDirects, g.id) && !linked(e2eeSelfGroups, g.id) && !linked(e2eeGroupMembers, g.id));
        for (const g of hit) dropGroup(g.id);
        return { count: hit.length };
      }),
    },
    waitlistSignup: {
      deleteMany: vi.fn(async ({ where }: { where: { email: string } }) => {
        const hit = waitlistSignups.filter((row) => row.email === where.email);
        for (const row of hit) waitlistSignups.splice(waitlistSignups.indexOf(row), 1);
        return { count: hit.length };
      }),
    },
    conversation: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => find("conversation", conversations, where)[0] ?? null),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        const hit = find("conversation", conversations, where);
        for (const c of hit) dropConversation(c.id);
        return { count: hit.length };
      }),
    },
    directMessage: {
      findUnique: vi.fn(async ({ where }: { where: { clientId: string } }) => {
        const found = directMessages.find((m) => m.clientId === where.clientId);
        return found ? directMessageWith(found) : null;
      }),
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const found = find("directMessage", directMessages, where)[0];
        return found ? directMessageWith(found) : null;
      }),
      findMany: vi.fn(async ({ where, take }: { where: Row; take?: number }) =>
        find("directMessage", directMessages, where)
          .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime() || b.sequence - a.sequence)
          .slice(0, take)
          .map(directMessageWith),
      ),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const message = { id: `dm-${nextId++}`, editedAt: null, ...data, createdAt: tick() };
        directMessages.push(message);
        return directMessageWith(message);
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const gone = directMessageWith(directMessages.find((m) => m.id === where.id)!);
        dropDirectMessage(where.id);
        return gone;
      }),
    },
    attachment: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const found = attachments.find((a) => a.id === where.id);
        if (!found) return null;
        const channel = channels.find((c) => c.id === found.channelId);
        return { ...found, channel: channel ? { serverId: channel.serverId } : null };
      }),
      findMany: vi.fn(async ({ where, select, take }: { where?: Row; select?: Row; take?: number; orderBy?: unknown }) => {
        const found = find("attachment", attachments, where).sort(byCreated).slice(0, take);
        // The export asks for the place of each file too; every other caller reads the id or the file's own fields
        return found.map((a) => {
          if (!select?.channel && !select?.conversation) return a;
          const channel = channels.find((c) => c.id === a.channelId);
          const conversation = conversations.find((c) => c.id === a.conversationId);
          return {
            ...a,
            channel: channel ? { name: channel.name, nameSealed: channel.nameSealed ?? null, server: servers.find((s) => s.id === channel.serverId) } : null,
            conversation: conversation ? { ...conversation, userOne: userOf(conversation.userOneId), userTwo: userOf(conversation.userTwoId) } : null,
          };
        });
      }),
      count: vi.fn(async ({ where }: { where: Row }) => find("attachment", attachments, where).length),
      aggregate: vi.fn(async ({ where }: { where?: Row }) => ({
        _sum: { size: find("attachment", attachments, where).reduce<number | null>((total, a) => (total ?? 0) + a.size, null) },
      })),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = {
          channelId: null,
          conversationId: null,
          messageId: null,
          directMessageId: null,
          e2ee: false,
          e2eeSentAt: null,
          ...data,
          createdAt: tick(),
        };
        // The CHECKs of the migration
        if ((row.channelId === null) === (row.conversationId === null)) throw new Error('violates check constraint "Attachment_one_place"');
        attachments.push(row);
        return fileFields(row);
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const hit = find("attachment", attachments, where);
        for (const a of hit) Object.assign(a, data);
        return { count: hit.length };
      }),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        const hit = find("attachment", attachments, where);
        for (const a of hit) attachments.splice(attachments.indexOf(a), 1);
        return { count: hit.length };
      }),
    },
    user: {
      // The export reads the person with their memberships (no messages or read markers here: the files are listed separately)
      findUnique: vi.fn(async ({ where }: { where: { id?: string; avatarId?: string } }) => {
        // A profile picture is found by its id
        if (where.avatarId !== undefined) return users.find((u) => u.avatarId === where.avatarId) ?? null;
        const user = userOf(where.id!);
        const memberships = members
          .filter((m) => m.userId === where.id)
          .map((m) => ({ ...m, server: servers.find((server) => server.id === m.serverId), messages: [], reads: [] }));
        return user ? { ...user, createdAt: new Date(), termsVersion: null, termsAcceptedAt: null, memberships, reactions: [], mentions: [], servers: [] } : null;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(userOf(where.id)!, data)),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const user = userOf(where.id)!;
        dropUser(where.id);
        return user;
      }),
    },
    // The row locks that read the file a picture has now: the old id of a profile picture or of a server icon
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes('"avatarId" FROM "User"')) return [{ avatarId: userOf(values[0] as string)?.avatarId ?? null }];
      if (sql.includes('"iconId" FROM "Server"')) {
        const server = servers.find((s) => s.id === values[0]);
        return server ? [{ iconId: server.iconId ?? null }] : [];
      }
      return [];
    }),
    // A transaction that throws leaves no trace, as in the database: the tables are put back as they were
    $transaction: vi.fn(async (work: unknown) => {
      if (typeof work !== "function") return Promise.all(work as Promise<unknown>[]);
      const before = tables().map((table) => structuredClone(table));
      try {
        return await (work as (tx: unknown) => Promise<unknown>)(prisma);
      } catch (error) {
        tables().forEach((table, i) => table.splice(0, table.length, ...before[i]));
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
    conversations,
    directMessages,
    attachments,
    e2eeDirects,
    e2eeGroups,
    e2eeGroupMembers,
    e2eeCommits,
    e2eeMessages,
    e2eeSelfGroups,
    waitlistSignups,
    reset() {
      for (const table of [users, servers, members, channels, channelMembers, messages, conversations, directMessages, attachments, e2eeDirects, e2eeGroups, e2eeGroupMembers, e2eeCommits, e2eeMessages, e2eeSelfGroups, waitlistSignups]) table.length = 0;
      nextId = 1;
    },
    addUser(id: string, name: string | null) {
      users.push({ id, name, email: `${id}@example.test`, clerkId: `mock-${id}`, termsVersion: null, termsAcceptedAt: null, avatarId: null, avatarType: null, avatarSize: null });
    },
    addServer(id: string, ownerId: string, isRestricted = false) {
      servers.push({ id, name: `Server ${id}`, ownerId, isRestricted, inviteCode: id, description: null, iconId: null, iconType: null, iconSize: null });
    },
    addChannel(id: string, serverId: string, name = id, options: { isPrivate?: boolean } = {}) {
      channels.push({ id, serverId, name, position: channels.length, createdAt: tick(), isPrivate: options.isPrivate ?? false });
    },
    /** Put a member (by user id) on the list of a private channel. */
    listOn(channelId: string, userId: string) {
      const channel = channels.find((c) => c.id === channelId)!;
      const member = members.find((m) => m.userId === userId && m.serverId === channel.serverId)!;
      channelMembers.push({ channelId, memberId: member.id });
    },
    join(userId: string, serverId: string, role = "GUEST") {
      const member = { id: `member-${userId}-${serverId}`, userId, serverId, role, createdAt: tick() };
      members.push(member);
      return member;
    },
    addConversation(id: string, userOneId: string, userTwoId: string) {
      conversations.push({ id, userOneId, userTwoId, createdAt: tick() });
    },
    /** A file row as an upload would leave it (the bytes are the test's to write). */
    addAttachment(row: Row) {
      attachments.push({ channelId: null, conversationId: null, messageId: null, directMessageId: null, e2ee: false, e2eeSentAt: null, createdAt: tick(), ...row });
    },
    tick,
  };
}
