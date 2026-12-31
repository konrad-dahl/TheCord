// The in-memory database of a server that goes through the switch with everything running: the encryption tables of
// fake-e2ee-db.ts, and beside them the server, its channels, members, files and audit log as the routes under /api/servers and
// /api/attachments ask for them. One database, so what the switch writes is what the encryption routes then read.
import { createFakeE2eeDb } from "./fake-e2ee-db";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function matches(row: Row, where: Row | undefined, related: (row: Row, key: string) => Row | null): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, want]) => {
    if (key === "OR") return (want as Row[]).some((w) => matches(row, w, related));
    if (key === "AND") return (want as Row[]).every((w) => matches(row, w, related));
    if (key === "channel") {
      const other = related(row, key);
      return other !== null && matches(other, want as Row, related);
    }
    const have = row[key];
    if (want === null) return have === null || have === undefined;
    if (typeof want === "object" && !(want instanceof Date) && !Buffer.isBuffer(want)) {
      if ("in" in want) return (want.in as unknown[]).includes(have);
      if ("not" in want) return want.not === null ? have !== null && have !== undefined : have !== want.not;
      if ("lt" in want) return have < want.lt;
      if ("gt" in want) return have > want.gt;
      if ("gte" in want) return have >= want.gte;
      throw new Error(`the fake database does not know the filter on ${key}`);
    }
    return have === want;
  });
}

const sorted = (rows: Row[], orderBy: Row | Row[] | undefined): Row[] => {
  const keys = [orderBy ?? []].flat().flatMap((o) => Object.entries(o as Row));
  return [...rows].sort((a, b) => {
    for (const [field, dir] of keys) {
      const [x, y] = [a[field], b[field]];
      if (x < y) return dir === "desc" ? 1 : -1;
      if (x > y) return dir === "desc" ? -1 : 1;
    }
    return 0;
  });
};

export function createFakeSwitchedDb() {
  const base = createFakeE2eeDb();
  const servers: Row[] = [];
  const attachments: Row[] = [];
  const audit: Row[] = [];
  const users: Row[] = [];
  const channels = base.tables.channel;
  const members = base.tables.member;

  const related = (row: Row) => channels.rows.find((c) => c.id === row.channelId) ?? null;
  const where = (rows: Row[], filter?: Row) => rows.filter((r) => matches(r, filter, related));
  const none = async () => 0;

  const server = {
    async findUnique({ where: filter }: { where: Row }) {
      const found = where(servers, filter)[0];
      return found ? { ...found } : null;
    },
    async updateMany({ where: filter, data }: { where: Row; data: Row }) {
      const hit = where(servers, filter);
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
    async update({ where: filter, data }: { where: Row; data: Row }) {
      const row = where(servers, filter)[0];
      Object.assign(row, data);
      return { ...row, owner: users.find((u) => u.id === row.ownerId), invites: [] };
    },
  };

  const channel = {
    ...channels,
    get rows() {
      return channels.rows;
    },
    async create({ data }: { data: Row }) {
      return channels.create({ data: { nameSealed: null, topic: null, kind: "TEXT", serverId: null, ...data } });
    },
    async findMany({ where: filter, orderBy }: { where?: Row; orderBy?: Row | Row[] } = {}) {
      return sorted(where(channels.rows, filter), orderBy).map((r) => ({ ...r }));
    },
    async aggregate({ where: filter }: { where?: Row }) {
      const found = where(channels.rows, filter);
      return { _max: { position: found.length ? Math.max(...found.map((c) => c.position)) : null } };
    },
  };

  const member = {
    ...members,
    get rows() {
      return members.rows;
    },
    async findFirst({ where: filter }: { where: Row }) {
      const found = where(members.rows, filter)[0];
      return found ? { ...found, server: servers.find((s) => s.id === found.serverId), user: users.find((u) => u.id === found.userId) } : null;
    },
    async findUnique({ where: filter }: { where: Row }) {
      return member.findFirst({ where: filter });
    },
  };

  const attachment = {
    async create({ data }: { data: Row }) {
      const row = { createdAt: new Date(), messageId: null, directMessageId: null, conversationId: null, channelId: null, e2ee: false, e2eeSentAt: null, ...data };
      attachments.push(row);
      return { ...row };
    },
    async findUnique({ where: filter }: { where: Row }) {
      const found = where(attachments, filter)[0];
      return found ? { ...found } : null;
    },
    async findMany({ where: filter }: { where?: Row } = {}) {
      return where(attachments, filter).map((r) => ({ ...r }));
    },
    async count({ where: filter }: { where?: Row } = {}) {
      return where(attachments, filter).length;
    },
    async aggregate({ where: filter }: { where?: Row }) {
      const found = where(attachments, filter);
      return { _sum: { size: found.length ? found.reduce((n, r) => n + r.size, 0) : null } };
    },
    async updateMany({ where: filter, data }: { where?: Row; data: Row }) {
      const hit = where(attachments, filter);
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
    async deleteMany({ where: filter }: { where?: Row }) {
      const gone = where(attachments, filter);
      for (const row of gone) attachments.splice(attachments.indexOf(row), 1);
      return { count: gone.length };
    },
  };

  const auditEntry = {
    async create({ data }: { data: Row }) {
      audit.push(data);
      return data;
    },
    async updateMany() {
      return { count: 0 };
    },
  };

  const prisma: Row = {
    ...base.tables,
    server,
    channel,
    member,
    attachment,
    auditEntry,
    message: { count: none },
    messageEdit: { count: none },
    reaction: { count: none },
    report: { count: none },
    timeout: { findUnique: async () => null },
    voiceParticipant: { findMany: async () => [] },
    // The limits' statements are the store's own; any other (a row lock) answers nothing
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => (/RateCounter|pg_database_size/.test(strings.join("?")) ? base.prisma.$queryRaw(strings, ...values) : []),
  };
  // One transaction at a time. Nothing here rolls back: no test of the whole path makes a transaction fail
  let queue: Promise<unknown> = Promise.resolve();
  prisma.$transaction = <T>(work: (tx: Row) => Promise<T>): Promise<T> => {
    const run = queue.then(() => work(prisma));
    queue = run.catch(() => undefined);
    return run;
  };

  /** Every value of every row, the encryption store's and the server's, as a dump of the database would hold it. */
  const dump = () => {
    const text = (v: unknown) => (Buffer.isBuffer(v) ? v.toString("utf8") : v instanceof Date ? v.toISOString() : String(v));
    return [base.dump(), ...[servers, channels.rows, attachments, audit].flatMap((rows) => rows.map((r) => Object.values(r).map(text).join("\t")))].join("\n");
  };

  return { prisma, tables: base.tables, servers, attachments, audit, users, dump };
}
