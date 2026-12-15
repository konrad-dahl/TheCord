// The RateCounter table (src/lib/stored-limits.ts) for tests that run the real counter: the one statement that opens a
// window or adds to it is answered the way the database answers it, and the rows are kept in an array that outlives a
// "restart" (a fresh import of the module), as the table outlives the container. Put over another stand-in with
// withRateCounters, which hands every other raw query to it.
import { vi } from "vitest";

export interface RateRow {
  userId: string;
  bucket: string;
  windowStart: number;
  count: number;
}

export function createRateCounters() {
  const rows: RateRow[] = [];
  const deleteMany = vi.fn(async ({ where }: { where: { windowStart: { lt: bigint } } }) => {
    const before = rows.length;
    for (let i = rows.length - 1; i >= 0; i--) if (BigInt(rows[i].windowStart) < where.windowStart.lt) rows.splice(i, 1);
    return { count: before - rows.length };
  });

  /** INSERT ... ON CONFLICT ("userId", "bucket") DO UPDATE ... RETURNING "windowStart", "count", step by step as the SQL reads. */
  async function step(values: unknown[]) {
    const [userId, bucket, opened, expired] = values as [string, string, bigint, bigint];
    const row = rows.find((r) => r.userId === userId && r.bucket === bucket);
    if (!row) {
      const made = { userId, bucket, windowStart: Number(opened), count: 1 };
      rows.push(made);
      return [{ windowStart: BigInt(made.windowStart), count: made.count }];
    }
    if (BigInt(row.windowStart) <= expired) Object.assign(row, { windowStart: Number(opened), count: 1 });
    else row.count += 1;
    return [{ windowStart: BigInt(row.windowStart), count: row.count }];
  }

  // The same for CallerRateCounter: rows keyed by caller instead of by person
  const callerRows: RateRow[] = [];
  const callerDeleteMany = vi.fn(async ({ where }: { where: { windowStart: { lt: bigint } } }) => {
    const before = callerRows.length;
    for (let i = callerRows.length - 1; i >= 0; i--) if (BigInt(callerRows[i].windowStart) < where.windowStart.lt) callerRows.splice(i, 1);
    return { count: before - callerRows.length };
  });
  async function callerStep(values: unknown[]) {
    const [callerKey, bucket, opened, expired] = values as [string, string, bigint, bigint];
    const row = callerRows.find((r) => r.userId === callerKey && r.bucket === bucket);
    if (!row) {
      const made = { userId: callerKey, bucket, windowStart: Number(opened), count: 1 };
      callerRows.push(made);
      return [{ windowStart: BigInt(made.windowStart), count: made.count }];
    }
    if (BigInt(row.windowStart) <= expired) Object.assign(row, { windowStart: Number(opened), count: 1 });
    else row.count += 1;
    return [{ windowStart: BigInt(row.windowStart), count: row.count }];
  }

  return { rows, deleteMany, step, callerRows, callerDeleteMany, callerStep };
}

type Raw = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;

/** The prisma stand-in with the counter table added; any other raw query goes to the stand-in's own. */
export function withRateCounters<T extends { $queryRaw?: unknown }>(prisma: T, counters: ReturnType<typeof createRateCounters>) {
  const other = prisma.$queryRaw as Raw | undefined;
  return {
    ...prisma,
    rateCounter: { deleteMany: counters.deleteMany },
    callerRateCounter: { deleteMany: counters.callerDeleteMany },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes('INSERT INTO "RateCounter"')) return counters.step(values);
      if (strings.join("?").includes('INSERT INTO "CallerRateCounter"')) return counters.callerStep(values);
      return other ? other(strings, ...values) : [];
    }),
  };
}
