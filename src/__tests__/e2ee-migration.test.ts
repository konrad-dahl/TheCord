// @vitest-environment node
// The migration of the end-to-end encryption store runs before the container swap, so it must leave the running version
// working: it only adds, every step can run twice, and it names the ten tables and nothing that exists already.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(__dirname, "../../prisma/migrations");
const name = readdirSync(dir).find((e) => e.endsWith("_add_e2ee_storage"));
const sql = readFileSync(join(dir, name!, "migration.sql"), "utf8");
const body = sql.replace(/^--.*$/gm, "");
const TABLES = ["E2eeDevice", "E2eeKeyPackage", "E2eeGroup", "E2eeGroupMember", "E2eeCommit", "E2eeWelcome", "E2eeMessage", "E2eeBlob", "E2eePendingJoin", "E2eeKeyLogEntry"];

describe("the end-to-end encryption migration", () => {
  it("exists and creates the ten tables", () => {
    expect(name).toBeDefined();
    expect([...body.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)"/g)].map((m) => m[1]).sort()).toEqual([...TABLES].sort());
  });

  it("only adds: nothing is dropped, renamed, rewritten or deleted, and no existing table is altered but by a constraint on a new one", () => {
    expect(body).not.toMatch(/\bDROP\b/i);
    expect(body).not.toMatch(/\bRENAME\b/i);
    expect(body).not.toMatch(/^\s*UPDATE\b/im);
    expect(body).not.toMatch(/^\s*DELETE\b/im);
    expect(body).not.toMatch(/ALTER COLUMN|ADD COLUMN/i);
    expect(body).not.toMatch(/CREATE TYPE/i);
    for (const m of body.matchAll(/ALTER TABLE "(\w+)"/g)) expect(TABLES, m[1]).toContain(m[1]);
  });

  it("can run twice: every create and every constraint is guarded", () => {
    expect(body).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
    expect(body).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/);
    const constraints = body.match(/ADD CONSTRAINT/g) ?? [];
    expect(constraints.length).toBeGreaterThan(10);
    expect(body.match(/ADD CONSTRAINT[^;]*;\s*EXCEPTION WHEN duplicate_object/g) ?? []).toHaveLength(constraints.length);
  });

  it("holds every value as bytes, an id, a number or a time: no text column but ids", () => {
    const columns = [...body.matchAll(/^\s+"(\w+)" (TEXT|BYTEA|BIGINT|INTEGER|BOOLEAN|TIMESTAMP\(3\))/gm)];
    expect(columns.length).toBeGreaterThan(40);
    for (const [, column, type] of columns) if (type === "TEXT") expect(column === "id" || /Id$/.test(column), column).toBe(true);
  });

  it("deletes what hangs off a person or a server when they go", () => {
    expect(body).toMatch(/"E2eeDevice_userId_fkey" FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE/);
    expect(body).toMatch(/"E2eeGroup_serverId_fkey" FOREIGN KEY \("serverId"\) REFERENCES "Server"\("id"\) ON DELETE CASCADE/);
    expect(body).toMatch(/"E2eeKeyLogEntry_userId_fkey"[^;]*ON DELETE CASCADE/);
    expect(body).toMatch(/"E2eeBlob_userId_fkey"[^;]*ON DELETE CASCADE/);
  });

  it("keeps the unique keys the routes rely on: a key package ref, a message per group and client id, a commit per group and epoch, a log entry per previous hash", () => {
    expect(body).toMatch(/UNIQUE INDEX IF NOT EXISTS "E2eeKeyPackage_ref_key"/);
    expect(body).toMatch(/UNIQUE INDEX IF NOT EXISTS "E2eeMessage_groupId_clientId_key"/);
    expect(body).toMatch(/UNIQUE INDEX IF NOT EXISTS "E2eeMessage_groupId_seq_key"/);
    expect(body).toMatch(/CONSTRAINT "E2eeCommit_pkey" PRIMARY KEY \("groupId",\s*"epoch"\)/);
    expect(body).toMatch(/UNIQUE INDEX IF NOT EXISTS "E2eeKeyLogEntry_userId_prevHash_key"/);
    expect(body).toMatch(/"E2eeBlob_size_range" CHECK/);
  });

  it("states its dry-run query", () => {
    expect(sql).toMatch(/Dry run/i);
  });
});
