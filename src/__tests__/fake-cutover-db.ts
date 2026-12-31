// An in-memory database for the switch of a server (src/lib/legacy-cutover.ts): servers, channels, members and the audit log. It answers
// the calls the routes make and rolls a transaction back when it throws.
import { vi } from "vitest";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function createFakeCutoverDb() {
  const state = {
    servers: [] as Row[],
    channels: [] as Row[],
    members: [] as Row[],
    audit: [] as Row[],
    users: [] as Row[],
  };
  let n = 0;
  const id = (p: string) => `${p}-${++n}`;

  function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, want]) => {
      const have = row[key];
      if (want !== null && typeof want === "object" && !(want instanceof Date)) {
        if ("not" in want) return want.not === null ? have !== null && have !== undefined : have !== want.not;
        throw new Error(`the fake does not know the filter on ${key}`);
      }
      return (have ?? null) === (want ?? null);
    });
  }
  const find = (rows: Row[], where?: Row) => rows.filter((r) => matches(r, where));
  const prisma: Row = {
    server: {
      findUnique: vi.fn(async ({ where, select }: { where: { id: string }; select?: Row }) => {
        const s = state.servers.find((x) => x.id === where.id);
        if (!s) return null;
        return select ? Object.fromEntries(Object.keys(select).map((k) => [k, s[k] ?? null])) : { ...s };
      }),
      updateMany: vi.fn(async ({ where, data }: { where?: Row; data: Row }) => {
        const hit = find(state.servers, where);
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      }),
    },
    channel: {
      findMany: vi.fn(async ({ where, select }: { where?: Row; select?: Row } = {}) => find(state.channels, where).map((r) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, r[k]])) : { ...r }))),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = state.channels.find((c) => c.id === where.id)!;
        Object.assign(row, data);
        return { ...row };
      }),
    },
    member: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const m = state.members.find((x) => matches(x, where));
        return m ? { ...m, server: state.servers.find((s) => s.id === m.serverId), user: state.users.find((u) => u.id === m.userId) } : null;
      }),
    },
    auditEntry: {
      updateMany: vi.fn(async ({ where, data }: { where?: Row; data: Row }) => {
        const hit = find(state.audit, where);
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = { id: id("audit"), createdAt: new Date(), ...data };
        state.audit.push(row);
        return row;
      }),
    },
    // Runs the function on this same client and puts every table back as it was if it throws
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const keep = Object.fromEntries(Object.entries(state).filter(([, v]) => Array.isArray(v) && v.every((r) => typeof r === "object")).map(([k, v]) => [k, (v as Row[]).map((r) => ({ ...r }))]));
      try {
        return await fn(prisma);
      } catch (error) {
        for (const [k, rows] of Object.entries(keep)) {
          const list = (state as Row)[k] as Row[];
          list.splice(0, list.length, ...rows);
        }
        throw error;
      }
    }),
  };

  return {
    prisma,
    state,
    addUser(userId: string, name = userId) {
      state.users.push({ id: userId, name, email: `${userId}@example.test` });
    },
    addServer(serverId: string, ownerId: string, extra: Row = {}) {
      state.servers.push({ id: serverId, name: `Secret server ${serverId}`, ownerId, isRestricted: false, e2eeEnabledAt: null, legacyPurgedAt: null, nameSealed: null, ...extra });
      state.members.push({ id: `m-${serverId}-${ownerId}`, serverId, userId: ownerId, role: "OWNER", createdAt: new Date() });
      state.channels.push({ id: `${serverId}-general`, serverId, name: "general", nameSealed: null });
    },
    addMember(serverId: string, userId: string, role = "GUEST") {
      state.members.push({ id: `m-${serverId}-${userId}`, serverId, userId, role, createdAt: new Date() });
    },
    addChannel(serverId: string, channelId: string) {
      state.channels.push({ id: channelId, serverId, name: `plain-${channelId}`, nameSealed: null });
    },
  };
}
