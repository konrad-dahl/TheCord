// The migration that drops what the readable messages were stored in. It deletes for good, so what is checked here is that it cannot
// delete something: everything it drops is locked and counted first, and one row anywhere stops it before the first change.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const file = readFileSync(join(__dirname, "../../prisma/migrations/20261231100000_drop_plaintext_messages/migration.sql"), "utf8");
const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");
// Without the comments, so no rule is met by a sentence about it
const sql = file.replace(/^\s*--.*$/gm, "");

const guard = sql.slice(sql.indexOf("DO $$"), sql.indexOf("$$;", sql.indexOf("DO $$")));
const locked = [...sql.match(/LOCK TABLE ([^;]+) IN ACCESS EXCLUSIVE MODE;/)![1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
const droppedTables = [...sql.matchAll(/DROP TABLE "(\w+)"/g)].map((m) => m[1]);
/** The columns dropped from tables that stay, by table. */
const droppedColumns = [...sql.matchAll(/ALTER TABLE "(\w+)"\s+((?:DROP COLUMN "\w+",?\s*)+);/g)].map((m) => ({
  table: m[1],
  columns: [...m[2].matchAll(/DROP COLUMN "(\w+)"/g)].map((c) => c[1]),
}));
/** What the guard counts in a table: its line of the UNION, up to the next one. */
const counted = (table: string) => guard.match(new RegExp(`count\\(\\*\\)(?: AS n)? FROM "${table}"([\\s\\S]*?)(?=UNION ALL|\\) AS counts)`))?.[1];

describe("the migration that drops the readable messages", () => {
  it("drops the five tables and the columns of the two that stay, and nothing else", () => {
    expect([...droppedTables].sort()).toEqual(["DirectMessage", "Mention", "Message", "MessageEdit", "Reaction"]);
    expect(droppedColumns).toEqual([
      { table: "Attachment", columns: ["messageId", "directMessageId", "fileName", "contentType"] },
      { table: "Report", columns: ["targetMessageId", "targetDirectMessageId", "targetText"] },
    ]);
    // Every dropped column was read as a table's list above, so none is dropped in a form these tests do not see
    expect(sql.match(/DROP COLUMN/g)).toHaveLength(droppedColumns.flatMap((d) => d.columns).length);
    expect(sql).not.toMatch(/CASCADE|\bDELETE FROM\b|\bTRUNCATE\b|\bUPDATE\b/);
  });

  it("counts every row of a table it drops, with no condition", () => {
    for (const table of droppedTables) expect(counted(table)?.trim(), table).toBe("");
  });

  it("looks at every column it drops from a table that stays, so a row that uses one is counted", () => {
    for (const { table, columns } of droppedColumns) for (const column of columns) expect(counted(table), `${table}.${column}`).toContain(`"${column}"`);
    // A file that is not ciphertext would lose its name
    expect(counted("Attachment")).toContain('NOT "e2ee"');
    // Any one of the conditions is enough
    expect(counted("Attachment")).not.toContain("AND");
    expect(counted("Report")).not.toContain("AND");
  });

  it("stops on one row, and says what is left", () => {
    expect(guard).toMatch(/WHERE n > 0;\s+IF held IS NOT NULL THEN\s+RAISE EXCEPTION '[^']*%[^']*', held;/);
  });

  it("locks what it counts before it counts, gives up when it cannot have the lock, and changes nothing before both", () => {
    expect([...locked].sort()).toEqual([...droppedTables, ...droppedColumns.map((d) => d.table)].sort());
    const [timeout, lock, look, change] = [sql.indexOf("SET LOCAL lock_timeout = '5s';"), sql.indexOf("LOCK TABLE"), sql.indexOf("DO $$"), sql.search(/\b(ALTER|DROP|CREATE)\b/)];
    expect(timeout).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(timeout);
    expect(look).toBeGreaterThan(lock);
    expect(change).toBeGreaterThan(sql.indexOf("$$;", look));
  });

  it("is one transaction, the one Prisma runs the file in, so the exception leaves the database as it was", () => {
    expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK);/im);
    expect(sql).not.toMatch(/CONCURRENTLY/);
  });

  it("leaves the schema with none of it", () => {
    for (const table of droppedTables) expect(schema).not.toMatch(new RegExp(`model ${table} \\{`));
    for (const { table, columns } of droppedColumns) {
      const model = schema.match(new RegExp(`model ${table} \\{[\\s\\S]*?\\n\\}`))![0];
      for (const column of columns) expect(model, `${table}.${column}`).not.toMatch(new RegExp(`^\\s+${column}\\s`, "m"));
    }
  });
});
