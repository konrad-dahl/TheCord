// An in-memory stand-in for the two tables of blocking and reporting (UserBlock and Report), in the shape the routes and
// pages use. The other fake databases carry these models through fake-moderation-db.ts, so a route that asks whether two
// people have blocked each other finds "no" unless a test puts a block in. The methods are plain functions, so
// vi.resetAllMocks() in a test does not empty them.
type Row = Record<string, unknown>;

/** Whether a row satisfies a where object of the shapes these tables are asked: equality, null, `not`, `in`, `gt`, `lt`, AND, OR. */
export function matchRow(where: unknown, row: Row): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Row).every(([key, condition]) => {
    if (key === "AND") return (condition as unknown[]).every((c) => matchRow(c, row));
    if (key === "OR") return (condition as unknown[]).some((c) => matchRow(c, row));
    const value = row[key];
    if (condition === null) return value === null || value === undefined;
    if (condition instanceof Date) return value instanceof Date && value.getTime() === condition.getTime();
    if (typeof condition === "object") {
      const c = condition as { not?: unknown; in?: unknown[]; gt?: Date; lt?: Date };
      if ("not" in c) return c.not === null ? value !== null && value !== undefined : value !== c.not;
      if (c.in) return c.in.includes(value);
      if (c.gt) return value instanceof Date && value.getTime() > c.gt.getTime();
      if (c.lt) return value instanceof Date && value.getTime() < c.lt.getTime();
      throw new Error(`fake db: unsupported condition on ${key}`);
    }
    return value === condition;
  });
}

export function createFakeSafetyTables() {
  const blocks: Row[] = [];
  const reports: Row[] = [];
  let next = 1;
  // An hour before now, so a row made here counts in the day's window the code reads with the real clock (a fixed date went stale)
  let clock = Date.now() - 60 * 60 * 1000;
  const stamp = () => new Date((clock += 1000));

  const models = {
    userBlock: {
      findFirst: async ({ where }: { where?: Row } = {}) => blocks.find((row) => matchRow(where, row)) ?? null,
      findMany: async ({ where }: { where?: Row } = {}) => blocks.filter((row) => matchRow(where, row)),
      create: async ({ data }: { data: Row }) => {
        if (data.blockerId === data.blockedId) throw new Error('new row violates check constraint "UserBlock_not_self"');
        const row = { id: `block-${next++}`, createdAt: stamp(), ...data };
        blocks.push(row);
        return row;
      },
      deleteMany: async ({ where }: { where?: Row } = {}) => {
        const hit = blocks.filter((row) => matchRow(where, row));
        for (const row of hit) blocks.splice(blocks.indexOf(row), 1);
        return { count: hit.length };
      },
    },
    report: {
      findFirst: async ({ where }: { where?: Row } = {}) => reports.find((row) => matchRow(where, row)) ?? null,
      findUnique: async ({ where }: { where: { id: string } }) => reports.find((row) => row.id === where.id) ?? null,
      findMany: async ({ where, take }: { where?: Row; take?: number } = {}) =>
        reports.filter((row) => matchRow(where, row)).slice(0, take),
      count: async ({ where }: { where?: Row } = {}) => reports.filter((row) => matchRow(where, row)).length,
      create: async ({ data }: { data: Row }) => {
        const row = { id: `report-${next++}`, createdAt: stamp(), handledAt: null, handledById: null, e2eeGroupId: null, e2eeMessageId: null, evidence: null, evidenceExpiresAt: null, commitment: null, ...data };
        reports.push(row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = reports.find((r) => r.id === where.id)!;
        return Object.assign(row, data);
      },
      updateMany: async ({ where, data }: { where?: Row; data: Row }) => {
        const hit = reports.filter((row) => matchRow(where, row));
        for (const row of hit) Object.assign(row, data);
        return { count: hit.length };
      },
    },
  };

  return { blocks, reports, models };
}
