// An in-memory stand-in for the tables the direct message routes touch: users, servers' members, conversations, their
// messages and the read markers. It keeps the database's own rules where a test depends on them: the unique ordered
// pair and its CHECK on Conversation, a unique clientId, SET NULL on a deleted account and CASCADE from a deleted
// conversation, so a test of a route checks the rule and not the fake.
import { vi } from "vitest";
import { createAccountRecords } from "./fake-account-records";
import { createFakeModeration } from "./fake-moderation-db";

type Row = Record<string, unknown>;

/** Whether a row satisfies a where object of the shapes the direct routes send (OR, AND, equality, gt, lt, not). */
export function matches(where: unknown, row: Row): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Row).every(([key, condition]) => {
    if (key === "AND") return (condition as unknown[]).every((c) => matches(c, row));
    if (key === "OR") return (condition as unknown[]).some((c) => matches(c, row));
    const value = row[key];
    if (condition === null) return value === null || value === undefined;
    if (condition instanceof Date) return (value as Date).getTime() === condition.getTime();
    if (typeof condition === "object") {
      const c = condition as { gt?: unknown; lt?: unknown; not?: unknown };
      const num = (x: unknown) => (x instanceof Date ? x.getTime() : (x as string | number));
      if (c.gt !== undefined) return num(value) > num(c.gt);
      if (c.lt !== undefined) return num(value) < num(c.lt);
      if (c.not !== undefined) return value !== null && value !== undefined && value !== c.not;
      throw new Error(`fake db: unsupported condition on ${key}`);
    }
    return value === condition;
  });
}

export interface FakeUser {
  id: string;
  name: string | null;
  email: string;
}

interface ConversationRow {
  id: string;
  userOneId: string | null;
  userTwoId: string | null;
  createdAt: Date;
}

interface MessageRow {
  id: string;
  clientId: string;
  content: string;
  sentAt: Date;
  sequence: number;
  authorId: string | null;
  conversationId: string;
  editedAt: Date | null;
  createdAt: Date;
}

/** The error Prisma raises for a unique violation; the route recognises it by its class and code. */
async function uniqueViolation() {
  const { Prisma } = await import("@prisma/client");
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
}

export function createFakeDirectDb() {
  const users: FakeUser[] = [];
  const members: { id: string; userId: string; serverId: string }[] = [];
  const conversations: ConversationRow[] = [];
  const messages: MessageRow[] = [];
  const reads: { id: string; conversationId: string; userId: string; lastReadAt: Date }[] = [];
  let clock = Date.UTC(2026, 11, 15, 9, 0, 0);
  let nextId = 1;
  /** Every call moves the database clock a second on, so createdAt is always server-set and strictly increasing. */
  const tick = () => new Date((clock += 1000));
  const user = (id: string | null) => users.find((u) => u.id === id) ?? null;
  const withAuthor = (m: MessageRow) => ({ ...m, author: user(m.authorId) });

  const moderation = createFakeModeration();

  const prisma = {
    // The account delete reads the icons of the servers the person owned; this database holds none
    server: { findMany: vi.fn(async () => []) },
    ...moderation.models,
    ...createAccountRecords().models,
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => user(where.id)),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const gone = user(where.id);
        users.splice(users.indexOf(gone!), 1);
        // The database's own rules: the account's rows go or lose their link
        for (let i = members.length - 1; i >= 0; i--) if (members[i].userId === where.id) members.splice(i, 1);
        for (const c of conversations) {
          if (c.userOneId === where.id) c.userOneId = null;
          if (c.userTwoId === where.id) c.userTwoId = null;
        }
        for (const m of messages) if (m.authorId === where.id) m.authorId = null;
        for (let i = reads.length - 1; i >= 0; i--) if (reads[i].userId === where.id) reads.splice(i, 1);
        return gone;
      }),
    },
    member: {
      findFirst: vi.fn(async ({ where }: { where: { userId: string; server: { members: { some: { userId: string } } } } }) => {
        const other = where.server.members.some.userId;
        return members.find((m) => m.userId === where.userId && members.some((o) => o.serverId === m.serverId && o.userId === other)) ?? null;
      }),
      findMany: vi.fn(async () => [] as unknown[]),
    },
    // An account delete also clears the encrypted groups nobody can reach; there are none here (e2ee-delete.test.ts has them)
    e2eeGroup: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    // Nor any newsletter sign-up (account-deletion-choices.test.ts has them)
    waitlistSignup: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    conversation: {
      findUnique: vi.fn(async ({ where }: { where: { userOneId_userTwoId: { userOneId: string; userTwoId: string } } }) => {
        const pair = where.userOneId_userTwoId;
        return conversations.find((c) => c.userOneId === pair.userOneId && c.userTwoId === pair.userTwoId) ?? null;
      }),
      create: vi.fn(async ({ data }: { data: { userOneId: string; userTwoId: string } }) => {
        // CHECK ("userOneId" < "userTwoId"): the pair is ordered, and nobody has a conversation with themselves
        if (!(data.userOneId < data.userTwoId)) throw new Error('new row violates check constraint "Conversation_pair_ordered"');
        if (conversations.some((c) => c.userOneId === data.userOneId && c.userTwoId === data.userTwoId)) throw await uniqueViolation();
        const row = { id: `conv-${nextId++}`, ...data, createdAt: tick() };
        conversations.push(row);
        return row;
      }),
      findFirst: vi.fn(async ({ where }: { where: Row }) => conversations.find((c) => matches(where, c as unknown as Row)) ?? null),
      findMany: vi.fn(async ({ where, select }: { where: Row & { messages?: unknown }; select: Row }) => {
        const { messages: needsMessage, ...rest } = where;
        return conversations
          .filter((c) => matches(rest, c as unknown as Row) && (!needsMessage || messages.some((m) => m.conversationId === c.id)))
          .map((c) => {
            const row: Row = { ...c };
            const readsSelect = (select.reads as { where: { userId: string } } | undefined)?.where;
            if (readsSelect) row.reads = reads.filter((r) => r.conversationId === c.id && r.userId === readsSelect.userId);
            if (select.userOne) row.userOne = user(c.userOneId);
            if (select.userTwo) row.userTwo = user(c.userTwoId);
            if (select.messages) {
              row.messages = messages
                .filter((m) => m.conversationId === c.id)
                .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime() || b.sequence - a.sequence)
                .slice(0, 1);
            }
            return row;
          });
      }),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        let count = 0;
        for (let i = conversations.length - 1; i >= 0; i--) {
          if (!matches(where, conversations[i] as unknown as Row)) continue;
          const [gone] = conversations.splice(i, 1);
          // ON DELETE CASCADE
          for (let j = messages.length - 1; j >= 0; j--) if (messages[j].conversationId === gone.id) messages.splice(j, 1);
          for (let j = reads.length - 1; j >= 0; j--) if (reads[j].conversationId === gone.id) reads.splice(j, 1);
          count++;
        }
        return { count };
      }),
    },
    directMessage: {
      findUnique: vi.fn(async ({ where }: { where: { clientId: string } }) => {
        const found = messages.find((m) => m.clientId === where.clientId);
        return found ? withAuthor(found) : null;
      }),
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const found = messages.find((m) => matches(where, m as unknown as Row));
        return found ? withAuthor(found) : null;
      }),
      findMany: vi.fn(async ({ where, take, orderBy }: { where: Row; take?: number; orderBy?: { sentAt?: "asc" | "desc" }[] }) => {
        const direction = orderBy?.[0]?.sentAt === "asc" ? -1 : 1;
        const found = messages
          .filter((m) => matches(where, m as unknown as Row))
          .sort((a, b) => direction * (b.sentAt.getTime() - a.sentAt.getTime() || b.sequence - a.sequence || (a.id < b.id ? 1 : -1)));
        return found.slice(0, take).map((m) => ({ ...withAuthor(m), conversation: conversations.find((c) => c.id === m.conversationId) && withPair(m.conversationId) }));
      }),
      create: vi.fn(async ({ data }: { data: Omit<MessageRow, "id" | "editedAt" | "createdAt"> }) => {
        if (messages.some((m) => m.clientId === data.clientId)) throw await uniqueViolation();
        const row: MessageRow = { id: `dm-${nextId++}`, editedAt: null, createdAt: tick(), ...data };
        messages.push(row);
        return withAuthor(row);
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MessageRow> }) => {
        const row = messages.find((m) => m.id === where.id)!;
        Object.assign(row, data);
        return withAuthor(row);
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = messages.find((m) => m.id === where.id)!;
        messages.splice(messages.indexOf(row), 1);
        return withAuthor(row);
      }),
      groupBy: vi.fn(async ({ where }: { by: string[]; where: unknown }) => {
        const counts = new Map<string, number>();
        for (const m of messages.filter((row) => matches(where, row as unknown as Row))) {
          counts.set(m.conversationId, (counts.get(m.conversationId) ?? 0) + 1);
        }
        return [...counts].map(([conversationId, count]) => ({ conversationId, _count: { _all: count } }));
      }),
    },
    conversationRead: {
      // As Prisma runs an upsert with an empty update: it looks first and inserts after, so two at once can both find
      // nothing and the second insert meets the unique index
      upsert: vi.fn(async ({ create }: { create: { conversationId: string; userId: string; lastReadAt: Date } }) => {
        const taken = () => reads.some((r) => r.conversationId === create.conversationId && r.userId === create.userId);
        if (taken()) return;
        await Promise.resolve();
        if (taken()) throw await uniqueViolation();
        reads.push({ id: `read-${nextId++}`, ...create });
      }),
      // One INSERT ... ON CONFLICT DO NOTHING: a row that is already there is skipped, however many ask at once
      createMany: vi.fn(async ({ data, skipDuplicates }: { data: { conversationId: string; userId: string; lastReadAt: Date }[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const row of data) {
          if (reads.some((r) => r.conversationId === row.conversationId && r.userId === row.userId)) {
            if (skipDuplicates) continue;
            throw await uniqueViolation();
          }
          reads.push({ id: `read-${nextId++}`, ...row });
          count++;
        }
        return { count };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { conversationId: string; userId: string; lastReadAt: { lt: Date } }; data: { lastReadAt: Date } }) => {
        const row = reads.find((r) => r.conversationId === where.conversationId && r.userId === where.userId && r.lastReadAt < where.lastReadAt.lt);
        if (row) row.lastReadAt = data.lastReadAt;
        return { count: row ? 1 : 0 };
      }),
      findUnique: vi.fn(async ({ where }: { where: { conversationId_userId: { conversationId: string; userId: string } } }) =>
        reads.find((r) => r.conversationId === where.conversationId_userId.conversationId && r.userId === where.conversationId_userId.userId) ?? null,
      ),
    },
    // Nor channel messages: the export asks for the ones the person wrote, and there are none
    message: { findMany: vi.fn(async () => []) },
    // No files in these tests: the routes that delete or export ask which files there are, and there are none
    attachment: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (work: Promise<unknown>[]) => Promise.all(work)),
  };

  /** The conversation with both participants, as the export reads it. */
  function withPair(conversationId: string) {
    const c = conversations.find((row) => row.id === conversationId)!;
    return { ...c, userOne: user(c.userOneId), userTwo: user(c.userTwoId) };
  }

  return {
    moderation,
    prisma,
    users,
    members,
    conversations,
    messages,
    reads,
    addUser(id: string, name: string | null) {
      users.push({ id, name, email: `${id}@example.test` });
    },
    /** A person belongs to a server. */
    join(userId: string, serverId: string) {
      members.push({ id: `member-${userId}-${serverId}`, userId, serverId });
    },
    leave(userId: string, serverId: string) {
      const at = members.findIndex((m) => m.userId === userId && m.serverId === serverId);
      if (at !== -1) members.splice(at, 1);
    },
    reset() {
      users.length = members.length = conversations.length = messages.length = reads.length = 0;
    },
  };
}
