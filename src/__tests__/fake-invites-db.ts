// An in-memory database for the invite tests: servers, members, invites, join requests, bans and the audit log, with the unique
// indexes the real one has (a membership once per person and server, a join request once per person and server, a token once)
// and transactions that roll back when the function throws, as Postgres does. It answers the queries src/lib/invites.ts, the
// invite routes and rbac.ts make, and no others.
import { Prisma } from "@prisma/client";
import { vi } from "vitest";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const conflict = () => new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "5" });

export function createFakeInvites() {
  const state = {
    users: [] as Row[],
    servers: [] as Row[],
    members: [] as Row[],
    invites: [] as Row[],
    requests: [] as Row[],
    bans: [] as Row[],
    audit: [] as Row[],
    devices: [] as Row[],
  };
  let seq = 0;
  const id = (prefix: string) => `${prefix}-${++seq}`;
  const tables = () => Object.entries(state) as Array<[keyof typeof state, Row[]]>;

  const matches = (row: Row, where: Row | undefined): boolean =>
    !where ||
    Object.entries(where).every(([key, want]) => {
      if (want && typeof want === "object" && !(want instanceof Date)) {
        if ("in" in want) return want.in.includes(row[key]);
        if ("gt" in want) return row[key] > want.gt;
        if ("lt" in want) return row[key] < want.lt;
        if ("not" in want) return row[key] !== want.not;
        if ("equals" in want) return row[key] === want.equals;
        return false;
      }
      return row[key] === want;
    });

  const prisma = {
    user: { findUnique: vi.fn(async ({ where }: { where: Row }) => state.users.find((u) => matches(u, where)) ?? null) },
    server: {
      findUnique: vi.fn(async ({ where }: { where: Row }) => {
        const server = state.servers.find((s) => matches(s, where));
        return server ? { ...server, _count: { members: state.members.filter((m) => m.serverId === server.id).length } } : null;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const rows = state.servers.filter((s) => matches(s, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      }),
    },
    member: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const member = state.members.find((m) => matches(m, where));
        return member ? { ...member, server: state.servers.find((s) => s.id === member.serverId), user: state.users.find((u) => u.id === member.userId) } : null;
      }),
      findUnique: vi.fn(async ({ where, include }: { where: Row; include?: Row }) => {
        const member = state.members.find((m) => matches(m, where));
        if (!member) return null;
        return include?.user ? { ...member, user: state.users.find((u) => u.id === member.userId) } : { ...member };
      }),
      findMany: vi.fn(async ({ where }: { where: Row }) => state.members.filter((m) => matches(m, where)).map((m) => ({ ...m }))),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        const keep = state.members.filter((m) => !matches(m, where));
        const count = state.members.length - keep.length;
        state.members.splice(0, state.members.length, ...keep);
        return { count };
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        if (state.members.some((m) => m.userId === data.userId && m.serverId === data.serverId)) throw conflict();
        const row = { id: id("member"), role: "GUEST", createdAt: new Date(), ...data };
        state.members.push(row);
        return row;
      }),
    },
    ban: {
      findUnique: vi.fn(async ({ where }: { where: { serverId_userId: { serverId: string; userId: string } } }) =>
        state.bans.find((b) => b.serverId === where.serverId_userId.serverId && b.userId === where.serverId_userId.userId) ?? null,
      ),
    },
    invite: {
      findUnique: vi.fn(async ({ where, include }: { where: Row; include?: Row }) => {
        const invite = state.invites.find((i) => matches(i, where));
        if (!invite) return null;
        if (!include?.server) return { ...invite };
        const server = state.servers.find((s) => s.id === invite.serverId)!;
        return { ...invite, server: { ...server, _count: { members: state.members.filter((m) => m.serverId === server.id).length } } };
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        if (state.invites.some((i) => i.token === data.token)) throw conflict();
        const row = { id: id("invite"), uses: 0, revokedAt: null, maxUses: null, preview: null, createdAt: new Date(), ...data };
        state.invites.push(row);
        return { ...row };
      }),
      findFirst: vi.fn(async ({ where }: { where: Row }) => state.invites.find((i) => matches(i, where)) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const rows = state.invites.filter((i) => matches(i, where));
        for (const row of rows) {
          for (const [key, value] of Object.entries(data)) {
            if (value && typeof value === "object" && "increment" in value) row[key] += value.increment;
            else row[key] = value;
          }
        }
        return { count: rows.length };
      }),
    },
    joinRequest: {
      findUnique: vi.fn(async ({ where }: { where: { serverId_userId: { serverId: string; userId: string } } }) =>
        state.requests.find((r) => r.serverId === where.serverId_userId.serverId && r.userId === where.serverId_userId.userId) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: Row }) =>
        state.requests
          .filter((r) => matches(r, where))
          .sort((a, b) => a.createdAt - b.createdAt)
          .map((r) => ({ ...r, user: state.users.find((u) => u.id === r.userId) })),
      ),
      count: vi.fn(async ({ where }: { where: Row }) => state.requests.filter((r) => matches(r, where)).length),
      groupBy: vi.fn(async ({ where }: { where: { serverId: { in: string[] }; status: string } }) =>
        where.serverId.in.flatMap((serverId) => {
          const n = state.requests.filter((r) => r.serverId === serverId && r.status === where.status).length;
          return n > 0 ? [{ serverId, _count: { _all: n } }] : [];
        }),
      ),
      create: vi.fn(async ({ data }: { data: Row }) => {
        if (state.requests.some((r) => r.userId === data.userId && r.serverId === data.serverId)) throw conflict();
        const row = { id: id("request"), status: "PENDING", decidedById: null, decidedAt: null, createdAt: new Date(), ...data };
        state.requests.push(row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const rows = state.requests.filter((r) => matches(r, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      }),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        const keep = state.requests.filter((r) => !matches(r, where));
        const count = state.requests.length - keep.length;
        state.requests.splice(0, state.requests.length, ...keep);
        return { count };
      }),
    },
    // A person's devices: whoever has one has set their encryption up
    e2eeDevice: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => state.devices.find((d) => matches(d, where)) ?? null),
    },
    auditEntry: {
      create: vi.fn(async ({ data }: { data: Row }) => void state.audit.push({ id: id("audit"), ...data })),
    },
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      const before = tables().map(([name, rows]) => [name, rows.map((row) => ({ ...row }))] as const);
      try {
        return await work(prisma);
      } catch (error) {
        for (const [name, rows] of before) state[name].splice(0, state[name].length, ...rows);
        throw error;
      }
    }),
  };

  return {
    state,
    prisma,
    reset() {
      for (const [, rows] of tables()) rows.length = 0;
      seq = 0;
      vi.clearAllMocks();
    },
    addUser(userId: string, name = userId) {
      state.users.push({ id: userId, name, email: `${userId}@example.test`, avatarId: null });
    },
    addServer(serverId: string, over: Row = {}) {
      state.servers.push({ id: serverId, name: `Server ${serverId}`, requireApproval: false, ...over });
    },
    join(userId: string, serverId: string, role = "GUEST") {
      state.members.push({ id: `member-${userId}-${serverId}`, userId, serverId, role, createdAt: new Date() });
    },
    ban(userId: string, serverId: string, reason = "spam") {
      state.bans.push({ id: id("ban"), userId, serverId, reason, role: "GUEST", createdAt: new Date() });
    },
    /** A link as the owner made it: good for `days` days from the fake clock's now. */
    invite(token: string, serverId: string, over: Row = {}) {
      state.invites.push({ id: id("invite"), token, serverId, uses: 0, maxUses: null, revokedAt: null, preview: null, createdAt: new Date(), expiresAt: new Date(Date.now() + 7 * 86_400_000), ...over });
    },
  };
}
