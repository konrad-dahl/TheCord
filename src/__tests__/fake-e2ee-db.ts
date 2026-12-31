// An in-memory database for the end-to-end encryption tests: the ten E2ee tables and the members of servers, with the unique keys the
// real schema has (a duplicate throws Prisma's P2002), the defaults the schema sets, `increment` updates, and transactions that
// roll back when the function throws, as Postgres does. A write is applied one statement at a time, so a conditional
// `updateMany` (the compare-and-swap) behaves as the real one does. It answers the calls the routes under /api/e2ee make, and no others.
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const conflict = () => new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "5" });

const same = (a: unknown, b: unknown): boolean => {
  if (a == null || b == null) return (a ?? null) === (b ?? null);
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) return a.equals(b);
  return a === b;
};
const order = (a: any, b: any) => (a instanceof Date ? a.getTime() - b.getTime() : Buffer.isBuffer(a) ? Buffer.compare(a, b) : a < b ? -1 : a > b ? 1 : 0); // eslint-disable-line @typescript-eslint/no-explicit-any

/** The relations to one row that a filter may go through (see `join`). */
const RELATIONS = ["server", "channel", "closedChannel", "member", "group", "user"];

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, want]) => {
    if (key === "OR") return (want as Row[]).some((w) => matches(row, w));
    if (key === "AND") return (want as Row[]).every((w) => matches(row, w));
    if (key === "NOT") return !matches(row, want as Row);
    const have = row[key];
    // A relation, which only a joined row has: a list is asked for `some` of it, a single one is matched itself
    if (Array.isArray(have)) return have.some((r) => matches(r as Row, (want as Row).some as Row));
    if (RELATIONS.includes(key)) return !!have && matches(have as Row, want as Row);
    if (want !== null && typeof want === "object" && !(want instanceof Date) && !Buffer.isBuffer(want)) {
      return Object.entries(want as Row).every(([op, value]) => {
        if (op === "in") return (value as unknown[]).some((v) => same(have, v));
        if (op === "gt") return order(have, value) > 0;
        if (op === "gte") return order(have, value) >= 0;
        if (op === "lt") return order(have, value) < 0;
        if (op === "lte") return order(have, value) <= 0;
        if (op === "startsWith") return String(have).startsWith(value as string);
        if (op === "not") return !same(have, value);
        if (op === "equals") return same(have, value);
        throw new Error(`the fake database does not know the filter ${op}`);
      });
    }
    return same(have, want);
  });
}

/** A compound unique key in a where (`userId_passkeyId: { userId, passkeyId }`) is the fields it names. */
function flatten(where: Row): Row {
  return Object.fromEntries(Object.entries(where).flatMap(([key, value]) => (key.includes("_") && value !== null && typeof value === "object" && !(value instanceof Date) && !Buffer.isBuffer(value) ? Object.entries(value as Row) : [[key, value]])));
}

function apply(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === "object" && "increment" in value) {
      const by = (value as { increment: number | bigint }).increment;
      row[key] = typeof row[key] === "bigint" ? row[key] + BigInt(by) : row[key] + Number(by);
    } else row[key] = value;
  }
}

interface TableSpec {
  /** Sets of fields that must be unique together. */
  unique: string[][];
  defaults: () => Row;
  /** The row with its relations, for a filter that goes through one. */
  join?: (row: Row) => Row;
}

function table(spec: TableSpec) {
  let rows: Row[] = [];
  const api = {
    get rows() {
      return rows;
    },
    set rows(next: Row[]) {
      rows = next;
    },
    async create({ data }: { data: Row }) {
      const row = { ...spec.defaults(), ...data };
      for (const fields of spec.unique) {
        if (rows.some((r) => fields.every((f) => same(r[f], row[f])))) throw conflict();
      }
      rows.push(row);
      return { ...row };
    },
    async findFirst({ where, orderBy }: { where?: Row; orderBy?: Row } = {}) {
      return (await api.findMany({ where, orderBy, take: 1 }))[0] ?? null;
    },
    async findUnique({ where }: { where: Row }) {
      const found = rows.find((r) => matches(r, flatten(where)));
      return found ? { ...found } : null;
    },
    /** One row, changed in place and returned as it is after (the real client answers with the row after the change). */
    async update({ where, data }: { where: Row; data: Row }) {
      const found = rows.find((r) => matches(r, flatten(where)));
      if (!found) throw new Error("the fake database found no row to update");
      apply(found, data);
      return { ...found };
    },
    async upsert({ where, create, update }: { where: Row; create: Row; update: Row }) {
      const found = rows.find((r) => matches(r, flatten(where)));
      if (found) {
        apply(found, update);
        return { ...found };
      }
      return api.create({ data: create });
    },
    async findMany({ where, orderBy, take }: { where?: Row; orderBy?: Row; take?: number } = {}) {
      let found = rows.filter((r) => matches(spec.join ? spec.join(r) : r, where)).map((r) => ({ ...r }));
      if (orderBy) {
        const [[field, dir]] = Object.entries(orderBy);
        found.sort((a, b) => order(a[field], b[field]) * (dir === "desc" ? -1 : 1));
      }
      if (take !== undefined) found = found.slice(0, take);
      return found;
    },
    /** Grouped by the fields named, as `by` alone asks: one row per distinct combination. */
    async groupBy({ by, where }: { by: string[]; where?: Row }) {
      const seen = new Map(rows.filter((r) => matches(r, where)).map((r) => [by.map((f) => String(r[f])).join("\t"), Object.fromEntries(by.map((f) => [f, r[f]]))]));
      return [...seen.values()];
    },
    async count({ where }: { where?: Row } = {}) {
      return rows.filter((r) => matches(r, where)).length;
    },
    async updateMany({ where, data }: { where?: Row; data: Row }) {
      const found = rows.filter((r) => matches(r, where));
      for (const row of found) apply(row, data);
      return { count: found.length };
    },
    async deleteMany({ where }: { where?: Row } = {}) {
      const before = rows.length;
      rows = rows.filter((r) => !matches(r, where));
      return { count: before - rows.length };
    },
    async aggregate({ where }: { where?: Row; _sum?: Row; _count?: boolean }) {
      const found = rows.filter((r) => matches(r, where));
      return { _sum: { size: found.length ? found.reduce((n, r) => n + (r.size ?? 0), 0) : null }, _count: found.length };
    },
  };
  return api;
}

const now = () => new Date();

export function createFakeE2eeDb() {
  /** Whose account is suspended, by user id: the columns of User that a filter reads. */
  const suspensions = new Map<string, Row>();
  let seq = 0;
  /** A group with its devices, its server's members and its channel's list. */
  const groupWithRelations = (group: Row): Row => {
    const members: Row[] = tables.member.rows;
    const listOf = (channelId: string) => ({ members: tables.channelMember.rows.filter((l) => l.channelId === channelId).map((l) => ({ ...l, member: members.find((m) => m.id === l.memberId) ?? null })) });
    return {
      ...group,
      members: tables.e2eeGroupMember.rows.filter((m) => m.groupId === group.id),
      server: group.serverId ? { members: members.filter((m) => m.serverId === group.serverId) } : null,
      channel: group.channelId ? listOf(group.channelId) : null,
      closedChannel: group.closedChannelId ? listOf(group.closedChannelId) : null,
    };
  };
  const tables = {
    e2eeDevice: table({ unique: [["id"]], defaults: () => ({ createdAt: now(), revokedAt: null }) }),
    e2eeKeyPackage: table({ unique: [["id"], ["ref"]], defaults: () => ({ id: randomUUID(), lastResort: false, claimedAt: null, createdAt: now() }) }),
    e2eeGroup: table({
      unique: [["id"]],
      defaults: () => ({ id: randomUUID(), serverId: null, channelId: null, closedAt: null, closedChannelId: null, restartedAt: null, firstSeq: BigInt(0), unstoredById: null, epoch: BigInt(0), nextSeq: BigInt(0), createdAt: now() }),
      // What `groupFor` asks through (`groupWithRelations`)
      join: (group) => groupWithRelations(group),
    }),
    e2eeGroupMember: table({ unique: [["groupId", "deviceId"]], defaults: () => ({ cursorSeq: BigInt(0), cursorEpoch: BigInt(0), createdAt: now() }) }),
    e2eeCommit: table({ unique: [["groupId", "epoch"]], defaults: () => ({ createdAt: now() }) }),
    e2eeWelcome: table({
      unique: [["id"], ["groupId", "deviceId", "epoch"]],
      defaults: () => ({ id: randomUUID(), createdAt: now() }),
      join: (welcome): Row => {
        const group = tables.e2eeGroup.rows.find((g) => g.id === welcome.groupId);
        return { ...welcome, group: group ? groupWithRelations(group) : null };
      },
    }),
    e2eeMessage: table({ unique: [["id"], ["groupId", "seq"], ["groupId", "clientId"]], defaults: () => ({ id: randomUUID(), createdAt: now() }) }),
    e2eeBlob: table({ unique: [["id"]], defaults: () => ({ id: randomUUID(), createdAt: now() }) }),
    e2eePendingJoin: table({ unique: [["id"], ["groupId", "deviceId"]], defaults: () => ({ id: randomUUID(), createdAt: now() }) }),
    e2eeKeyLogEntry: table({ unique: [["seq"], ["userId", "prevHash"]], defaults: () => ({ seq: BigInt(++seq), createdAt: now() }) }),
    e2eeRecovery: table({ unique: [["userId"]], defaults: () => ({ failedAttempts: 0, lockedUntil: null, createdAt: now(), updatedAt: now() }) }),
    e2eeRecoveryPasskey: table({ unique: [["id"], ["userId", "passkeyId"]], defaults: () => ({ id: randomUUID(), createdAt: now() }) }),
    e2eeEnrolment: table({ unique: [["id"]], defaults: () => ({ id: randomUUID(), answer: null, approvedAt: null, createdAt: now() }) }),
    passkey: table({ unique: [["id"]], defaults: () => ({ id: randomUUID(), prfEnabled: false }) }),
    member: table({ unique: [["id"], ["userId", "serverId"]], defaults: () => ({ id: randomUUID(), role: "GUEST" }) }),
    joinRequest: table({ unique: [["id"], ["serverId", "userId"]], defaults: () => ({ id: randomUUID(), status: "PENDING", createdAt: now() }) }),
    // What a send to a server's group is checked against: whether the server is read-only, and who is timed out in it
    server: table({ unique: [["id"]], defaults: () => ({ isRestricted: false }) }),
    timeout: table({ unique: [["serverId", "userId"]], defaults: () => ({ reason: "" }) }),
    // The private channels a group can be the readers of, and who is listed on them
    channel: table({ unique: [["id"], ["serverId", "name"]], defaults: () => ({ id: randomUUID(), isPrivate: false, createdAt: now() }) }),
    channelMember: table({ unique: [["channelId", "memberId"]], defaults: () => ({}) }),
    // Who is in a voice room, which a removal that is owed is told to; a filter goes through the channel to its server
    voiceParticipant: table({
      unique: [["id"], ["userId"]],
      defaults: () => ({ id: randomUUID(), joinedAt: now() }),
      join: (row): Row => ({ ...row, channel: tables.channel.rows.find((c) => c.id === row.channelId) ?? null }),
    }),
    // The direct conversations (the pair, as the existing table holds it) and the two tables that bind groups to them
    conversation: table({ unique: [["id"], ["userOneId", "userTwoId"]], defaults: () => ({ id: randomUUID(), createdAt: now() }) }),
    e2eeDirect: table({ unique: [["conversationId"], ["groupId"]], defaults: () => ({ createdAt: now() }) }),
    // Web Push subscriptions, and the per-server and per-channel levels a person chose
    pushSubscription: table({
      unique: [["id"], ["endpoint"]],
      defaults: () => ({ id: randomUUID(), language: "en", createdAt: now() }),
      join: (row): Row => ({ ...row, user: { suspendedAt: null, suspendedUntil: null, ...suspensions.get(row.userId as string) } }),
    }),
    notificationSetting: table({ unique: [["id"], ["memberId", "channelId"]], defaults: () => ({ id: randomUUID() }) }),
    e2eeSelfGroup: table({ unique: [["userId"], ["groupId"]], defaults: () => ({ createdAt: now() }) }),
    // The stored limits, which the raw statements below write
    rateCounter: table({ unique: [["userId", "bucket"]], defaults: () => ({}) }),
    callerRateCounter: table({ unique: [["callerKey", "bucket"]], defaults: () => ({}) }),
    // The moderation log, which the owner's restart of a group writes to
    auditEntry: table({ unique: [["id"]], defaults: () => ({ id: randomUUID(), createdAt: now() }) }),
  };

  // A deleted group takes what hangs off it, as the foreign keys do
  const deleteGroups = tables.e2eeGroup.deleteMany;
  tables.e2eeGroup.deleteMany = async (query) => {
    const result = await deleteGroups(query);
    const kept = new Set(tables.e2eeGroup.rows.map((g) => g.id));
    for (const t of [tables.e2eeGroupMember, tables.e2eeCommit, tables.e2eeWelcome, tables.e2eeMessage, tables.e2eeBlob, tables.e2eePendingJoin]) t.rows = t.rows.filter((r) => kept.has(r.groupId));
    return result;
  };

  // A server that has members is one: a test adds a row only for one that is read-only
  const findServer = tables.server.findUnique;
  tables.server.findUnique = async (query: { where: Row }) =>
    (await findServer(query)) ?? (tables.member.rows.some((m) => m.serverId === query.where.id) ? { id: query.where.id, isRestricted: false } : null);

  // Transactions run one after another, which is what the row lock the compare-and-swap takes comes to in the real database
  let queue: Promise<unknown> = Promise.resolve();
  /** What `SELECT pg_database_size` answers; a test sets it. */
  const size = { bytes: 0 };
  const prisma = {
    ...tables,
    /** The three raw statements of the limits: the size of the database, a call counted in a window, and bytes counted in an hour. */
    async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> {
      const sql = strings.join("?");
      if (sql.includes("pg_database_size")) return [{ size: BigInt(size.bytes) }];
      // The queue's look for reports about the owner of a server: none here (reports-api.test.ts has those)
      if (sql.includes('FROM "Report"')) return [];
      if (!sql.includes('INSERT INTO "RateCounter"')) throw new Error("the fake database does not know this statement");
      const [userId, bucket, opened, last] = values as [string, string, bigint, bigint | number];
      const row = tables.rateCounter.rows.find((r) => r.userId === userId && r.bucket === bucket);
      const hourly = sql.includes("EXCLUDED");
      const add = hourly ? Number(last) : 1;
      if (!row) tables.rateCounter.rows.push({ userId, bucket, windowStart: opened, count: add });
      else if (hourly ? row.windowStart === opened : row.windowStart > last) row.count += add;
      else Object.assign(row, { windowStart: opened, count: add });
      const now = tables.rateCounter.rows.find((r) => r.userId === userId && r.bucket === bucket)!;
      return [{ windowStart: now.windowStart, count: now.count }];
    },
    /** The same object is the transaction client; a throw puts every table back as it was. */
    $transaction<T>(fn: (tx: typeof prisma) => Promise<T>): Promise<T> {
      const run = queue.then(() => inTransaction(fn));
      queue = run.catch(() => undefined);
      return run;
    },
  };
  async function inTransaction<T>(fn: (tx: typeof prisma) => Promise<T>): Promise<T> {
    {
      const saved = Object.entries(tables).map(([name, t]) => [name, t.rows.map((r) => ({ ...r }))] as const);
      const savedSeq = seq;
      try {
        return await fn(prisma);
      } catch (error) {
        for (const [name, rows] of saved) tables[name as keyof typeof tables].rows = rows;
        seq = savedSeq;
        throw error;
      }
    }
  }

  /** Every value stored, one row to a line, the way a data dump of the database would hold it: bytes as hex, dates as ISO text. */
  function dump(): string {
    const lines: string[] = [];
    for (const [name, t] of Object.entries(tables)) {
      if (name === "member" || name === "passkey" || name === "conversation" || name === "channel" || name === "channelMember" || name === "notificationSetting" || name === "server" || name === "timeout" || name === "joinRequest" || name === "rateCounter" || name === "callerRateCounter") continue; // the existing table of server memberships, which is not part of this store
      for (const row of t.rows) {
        lines.push(Object.values(row).map((v) => (Buffer.isBuffer(v) ? v.toString("hex") : v instanceof Date ? v.toISOString() : String(v))).join("\t"));
      }
    }
    return lines.join("\n");
  }

  return { prisma, tables, dump, size, suspensions };
}
