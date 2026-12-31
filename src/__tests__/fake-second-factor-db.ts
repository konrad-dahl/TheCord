// An in-memory stand-in for the four tables of the second factor (and the security log and the users beside them), with the few Prisma operations the code uses.
type Row = Record<string, unknown>;

const matches = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Row[]).some((branch) => matches(row, branch));
    if (key === "userId_purpose") return row.userId === (condition as Row).userId && row.purpose === (condition as Row).purpose;
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      const c = condition as Row;
      if ("in" in c) return (c.in as unknown[]).includes(row[key]);
      if ("lt" in c) return row[key] !== null && row[key] !== undefined && (row[key] as number) < (c.lt as number);
      if ("gt" in c) return row[key] !== null && row[key] !== undefined && (row[key] as number) > (c.gt as number);
      if ("not" in c) return row[key] !== c.not;
    }
    return row[key] === condition;
  });

function apply(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === "object" && !(value instanceof Date) && !(value instanceof Uint8Array) && !Array.isArray(value) && "increment" in value) {
      row[key] = ((row[key] as number) ?? 0) + ((value as Row).increment as number);
    } else row[key] = value;
  }
}

const pick = (row: Row, select?: Row): Row => (select ? Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]])) : { ...row });

export class Table {
  rows: Row[] = [];
  constructor(private readonly keys: string[], private readonly defaults: () => Row = () => ({})) {}
  private clone = (row: Row | undefined, select?: Row) => (row ? pick(row, select) : null);
  findUnique = async ({ where, select }: { where: Row; select?: Row }) => this.clone(this.rows.find((row) => matches(row, where)), select);
  findFirst = async ({ where, select }: { where: Row; select?: Row }) => this.clone(this.rows.find((row) => matches(row, where)), select);
  findMany = async ({ where = {}, select }: { where?: Row; select?: Row } = {}) => this.rows.filter((row) => matches(row, where)).map((row) => pick(row, select));
  count = async ({ where = {} }: { where?: Row } = {}) => this.rows.filter((row) => matches(row, where)).length;
  create = async ({ data, select }: { data: Row; select?: Row }) => {
    const row = { id: `${this.keys[0]}-${this.rows.length + 1}-${Math.random().toString(36).slice(2, 8)}`, ...this.defaults(), ...data };
    if (this.rows.some((other) => this.keys.every((key) => other[key] === row[key]))) throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
    this.rows.push(row);
    return pick(row, select);
  };
  createMany = async ({ data }: { data: Row[] }) => {
    for (const item of data) await this.create({ data: item });
    return { count: data.length };
  };
  update = async ({ where, data, select }: { where: Row; data: Row; select?: Row }) => {
    const row = this.rows.find((r) => matches(r, where));
    if (!row) throw new Error("Record not found");
    apply(row, data);
    return pick(row, select);
  };
  updateMany = async ({ where, data }: { where: Row; data: Row }) => {
    const found = this.rows.filter((r) => matches(r, where));
    found.forEach((row) => apply(row, data));
    return { count: found.length };
  };
  upsert = async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
    const row = this.rows.find((r) => matches(r, where));
    if (row) {
      apply(row, update);
      return { ...row };
    }
    return this.create({ data: create });
  };
  deleteMany = async ({ where = {} }: { where?: Row } = {}) => {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !matches(row, where));
    return { count: before - this.rows.length };
  };
}

export function fakeSecondFactorDb() {
  return {
    twoFactor: new Table(["userId"], () => ({ confirmedAt: null, lastUsedStep: null, failedAttempts: 0, lockedUntil: null })),
    twoFactorBackupCode: new Table(["userId", "hash"], () => ({ usedAt: null })),
    passkey: new Table(["credentialId"], () => ({ counter: 0n, lastUsedAt: null, createdAt: new Date() })),
    webauthnChallenge: new Table(["userId", "purpose"]),
    // The log the routes write to, and the person the mail is addressed to (a test that reads them seeds `user`)
    securityEvent: new Table(["id"]),
    user: new Table(["id"]),
    // What outlives a suspended account that was deleted: asked before anybody new is given an account
    suspensionAfterDeletion: new Table(["clerkIdHash"]),
    // Both forms of Prisma's transaction: a list of operations, and a callback that gets the client (no rollback here: a test
    // that needs one makes an operation throw before it changes anything)
    $transaction: async function (this: Record<string, unknown>, work: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) {
      return Array.isArray(work) ? Promise.all(work) : work(this);
    },
  };
}
