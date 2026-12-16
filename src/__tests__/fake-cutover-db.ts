// An in-memory database for the cut-over of a server (src/lib/legacy-cutover.ts): servers, channels, members, messages with the
// rows that hang on them (edit trails, reactions, mentions, files), reports and the audit log. It answers the calls the routes
// and the purge make, applies the cascades the schema has (a message takes its reactions, mentions, edit trails and file rows
// with it), rolls a transaction back when it throws, and keeps the text of every statement given to `$executeRawUnsafe`.
// Every message row carries a `searchVector` made from its content, as the generated column of the real table is, so a test can
// say the vectors are gone with the rows.
import { vi } from "vitest";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function createFakeCutoverDb() {
  const state = {
    servers: [] as Row[],
    channels: [] as Row[],
    members: [] as Row[],
    messages: [] as Row[],
    messageEdits: [] as Row[],
    reactions: [] as Row[],
    mentions: [] as Row[],
    attachments: [] as Row[],
    reports: [] as Row[],
    audit: [] as Row[],
    users: [] as Row[],
    raw: [] as string[],
    failVacuum: false,
  };
  let n = 0;
  const id = (p: string) => `${p}-${++n}`;

  const lookup: Record<string, (row: Row) => Row | undefined> = {
    channel: (row) => state.channels.find((c) => c.id === row.channelId),
    message: (row) => state.messages.find((m) => m.id === row.messageId),
  };
  function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, want]) => {
      if (key in lookup && want !== null && typeof want === "object") {
        const other = lookup[key](row);
        return !!other && matches(other, want);
      }
      const have = row[key];
      if (want !== null && typeof want === "object" && !(want instanceof Date)) {
        if ("not" in want) return want.not === null ? have !== null && have !== undefined : have !== want.not;
        throw new Error(`the fake does not know the filter on ${key}`);
      }
      return (have ?? null) === (want ?? null);
    });
  }
  const find = (rows: Row[], where?: Row) => rows.filter((r) => matches(r, where));
  const remove = (rows: Row[], where?: Row) => {
    const gone = find(rows, where);
    for (const r of gone) rows.splice(rows.indexOf(r), 1);
    return gone;
  };

  const model = (rows: () => Row[], extra: Record<string, unknown> = {}) => ({
    count: vi.fn(async ({ where }: { where?: Row } = {}) => find(rows(), where).length),
    findMany: vi.fn(async ({ where, select }: { where?: Row; select?: Row } = {}) => find(rows(), where).map((r) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, r[k]])) : { ...r }))),
    updateMany: vi.fn(async ({ where, data }: { where?: Row; data: Row }) => {
      const hit = find(rows(), where);
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    }),
    ...extra,
  });

  const cascadeMessages = (gone: Row[]) => {
    const ids = new Set(gone.map((m) => m.id));
    for (const list of [state.messageEdits, state.reactions, state.mentions, state.attachments]) {
      for (const r of [...list]) if (ids.has(r.messageId)) list.splice(list.indexOf(r), 1);
    }
  };

  const prisma: Row = {
    server: {
      findUnique: vi.fn(async ({ where, select }: { where: { id: string }; select?: Row }) => {
        const s = state.servers.find((x) => x.id === where.id);
        if (!s) return null;
        return select ? Object.fromEntries(Object.keys(select).map((k) => [k, s[k] ?? null])) : { ...s };
      }),
      updateMany: model(() => state.servers).updateMany,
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
    message: model(() => state.messages, {
      deleteMany: vi.fn(async ({ where }: { where?: Row }) => {
        const gone = remove(state.messages, where);
        cascadeMessages(gone);
        return { count: gone.length };
      }),
    }),
    messageEdit: {
      count: vi.fn(async ({ where }: { where?: Row }) => find(state.messageEdits, where).length),
    },
    reaction: { count: vi.fn(async ({ where }: { where?: Row }) => find(state.reactions, where).length) },
    attachment: model(() => state.attachments, {
      aggregate: vi.fn(async ({ where }: { where?: Row }) => ({ _sum: { size: find(state.attachments, where).reduce((a, r) => a + r.size, 0) || null } })),
      deleteMany: vi.fn(async ({ where }: { where?: Row }) => ({ count: remove(state.attachments, where).length })),
    }),
    report: model(() => state.reports),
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
    $executeRawUnsafe: vi.fn(async (sql: string) => {
      state.raw.push(sql);
      if (state.failVacuum && sql.startsWith("VACUUM")) throw new Error("permission denied");
      return 0;
    }),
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
    /** A message with a reaction, a mention, an edit trail and a file; returns the message and the file's id. */
    addMessage(serverId: string, channelId: string, content: string, options: { file?: { id: string; size: number } } = {}) {
      const messageId = id("msg");
      state.messages.push({ id: messageId, serverId, channelId, content, searchVector: content.toLowerCase().split(/\W+/).filter(Boolean) });
      state.reactions.push({ id: id("rx"), messageId, userId: "x", emoji: "👍" });
      state.mentions.push({ id: id("mn"), messageId, userId: "x" });
      state.messageEdits.push({ id: id("ed"), messageId, previousContent: `${content} (before)` });
      if (options.file) state.attachments.push({ id: options.file.id, channelId, messageId, size: options.file.size, e2ee: false, fileName: "secret.png", contentType: "image/png" });
      return { messageId, fileId: options.file?.id };
    },
    /** A file uploaded and never sent. */
    addPendingFile(channelId: string, fileId: string, size: number) {
      state.attachments.push({ id: fileId, channelId, messageId: null, size, e2ee: false, fileName: "pending.png", contentType: "image/png" });
    },
    addReport(serverId: string, targetText: string | null) {
      state.reports.push({ id: id("rep"), serverId, targetText, reason: "SPAM", note: "my own line" });
    },
  };
}
