// An in-memory stand-in for the tables the direct message routes touch: users, servers' members, conversations and
// the encrypted groups they have. It keeps the database's own rules where a test depends on them: the unique ordered
// pair and its CHECK on Conversation, SET NULL on a deleted account and CASCADE from a deleted conversation, so a test of a route checks the rule and not the fake.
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
      const c = condition as { in?: unknown[]; gt?: unknown; lt?: unknown; not?: unknown };
      if (c.in) return c.in.includes(value);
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

/** The error Prisma raises for a unique violation; the route recognises it by its class and code. */
async function uniqueViolation() {
  const { Prisma } = await import("@prisma/client");
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
}

export function createFakeDirectDb() {
  const users: FakeUser[] = [];
  const members: { id: string; userId: string; serverId: string }[] = [];
  const conversations: ConversationRow[] = [];
  /** The conversations that have an encrypted group (E2eeDirect). */
  const directs: { conversationId: string; groupId: string }[] = [];
  let clock = Date.UTC(2026, 11, 15, 9, 0, 0);
  let nextId = 1;
  /** Every call moves the database clock a second on, so createdAt is always server-set and strictly increasing. */
  const tick = () => new Date((clock += 1000));
  const user = (id: string | null) => users.find((u) => u.id === id) ?? null;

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
    e2eeGroupMember: { findMany: vi.fn(async () => []) },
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
      findMany: vi.fn(async ({ where }: { where: Row }) =>
        conversations.filter((c) => matches(where, c as unknown as Row)).map((c) => ({ ...c, userOne: user(c.userOneId), userTwo: user(c.userTwoId) })),
      ),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        let count = 0;
        for (let i = conversations.length - 1; i >= 0; i--) {
          if (!matches(where, conversations[i] as unknown as Row)) continue;
          const [gone] = conversations.splice(i, 1);
          // ON DELETE CASCADE
          for (let j = directs.length - 1; j >= 0; j--) if (directs[j].conversationId === gone.id) directs.splice(j, 1);
          count++;
        }
        return { count };
      }),
    },
    e2eeDirect: {
      findMany: vi.fn(async ({ where }: { where: { conversationId: { in: string[] } } }) => directs.filter((d) => where.conversationId.in.includes(d.conversationId))),
      findUnique: vi.fn(async ({ where }: { where: { conversationId: string } }) => directs.find((d) => d.conversationId === where.conversationId) ?? null),
    },
    // No files in these tests: the routes that delete or export ask which files there are, and there are none
    attachment: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (work: Promise<unknown>[]) => Promise.all(work)),
  };

  return {
    moderation,
    prisma,
    users,
    members,
    conversations,
    directs,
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
      users.length = members.length = conversations.length = directs.length = 0;
    },
  };
}
