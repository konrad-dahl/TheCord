// A small in-memory stand-in for the three moderation tables (Timeout, Ban, AuditEntry), in the shape the routes use:
// the pair of a server and a person is the key of a timeout and of a ban, and an audit entry is appended. The other
// fake databases carry these models, so a route that checks a timeout or a ban finds the answer "none" unless a test
// puts one in. The methods are plain functions, so vi.resetAllMocks() in a test does not empty them.
import { createFakeSafetyTables } from "./fake-safety-db";

type Row = Record<string, unknown> & { serverId: string; userId?: string };

interface Pair {
  serverId_userId: { serverId: string; userId: string };
}

export function createFakeModeration() {
  const timeouts: Row[] = [];
  const bans: Row[] = [];
  const audit: Row[] = [];
  let next = 1;
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const stamp = () => new Date((clock += 1000));

  /** The rows a where object of the shapes the app sends selects: the pair, a server, a person, and `until` after a time. */
  const select = (rows: Row[], where: Record<string, unknown> | undefined) =>
    rows.filter((row) => {
      if (!where) return true;
      const pair = (where as Partial<Pair>).serverId_userId;
      if (pair && (row.serverId !== pair.serverId || row.userId !== pair.userId)) return false;
      if (typeof where.serverId === "string" && row.serverId !== where.serverId) return false;
      if (typeof where.userId === "string" && row.userId !== where.userId) return false;
      const or = where.OR as Array<Record<string, unknown>> | undefined;
      if (or && !or.some((clause) => Object.entries(clause).every(([key, value]) => row[key] === value))) return false;
      const until = where.until as { gt?: Date } | undefined;
      if (until?.gt && !((row.until as Date).getTime() > until.gt.getTime())) return false;
      return true;
    });

  /** A row with the server it belongs to, as a query that selects the server returns it. */
  const withServer = (row: Row) => ({ ...row, server: { id: row.serverId, name: `Server ${row.serverId}` } });

  const table = (rows: Row[]) => ({
    findUnique: async ({ where }: { where: Partial<Pair> }) => select(rows, where)[0] ?? null,
    findFirst: async ({ where }: { where: Record<string, unknown> }) => select(rows, where)[0] ?? null,
    findMany: async ({ where }: { where?: Record<string, unknown> } = {}) => select(rows, where).map(withServer),
    upsert: async ({ where, create, update }: { where: Pair; create: Row; update: Row }) => {
      const found = select(rows, where)[0];
      if (found) return Object.assign(found, update);
      const row = { id: `row-${next++}`, createdAt: stamp(), ...create } as Row;
      rows.push(row);
      return row;
    },
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      const hit = select(rows, where);
      for (const row of hit) rows.splice(rows.indexOf(row), 1);
      return { count: hit.length };
    },
  });

  const safety = createFakeSafetyTables();

  const models = {
    ...safety.models,
    timeout: table(timeouts),
    ban: table(bans),
    auditEntry: {
      create: async ({ data }: { data: Row }) => {
        const row = { id: `audit-${next++}`, createdAt: stamp(), ...data } as Row;
        audit.push(row);
        return row;
      },
      findFirst: async ({ where }: { where: { id: string; serverId: string } }) =>
        audit.find((row) => row.id === where.id && row.serverId === where.serverId) ?? null,
      findMany: async ({ where }: { where?: Record<string, unknown> } = {}) => select(audit, where).map(withServer),
    },
  };

  return { timeouts, bans, audit, blocks: safety.blocks, reports: safety.reports, models };
}
