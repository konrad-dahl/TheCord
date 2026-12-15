// @vitest-environment node
// The migrations of the invite work run before the container swap, so they must leave the running version working: nothing
// existing is dropped or rewritten, every step can run twice, and the copy of the old codes skips one already copied.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(__dirname, "../../prisma/migrations");
const sqlOf = (suffix: string) => {
  const name = readdirSync(dir).find((e) => e.endsWith(suffix));
  expect(name, suffix).toBeDefined();
  return readFileSync(join(dir, name!, "migration.sql"), "utf8");
};
const code = (sql: string) => sql.replace(/^--.*$/gm, "");

describe("the audit action", () => {
  it("adds INVITE_REGENERATED to the enum and nothing else", () => {
    expect(code(sqlOf("_invite_regenerated_audit")).trim()).toBe(`ALTER TYPE "ModerationAction" ADD VALUE 'INVITE_REGENERATED';`);
  });
});

describe("invites that expire and join requests", () => {
  const sql = sqlOf("_invites_expire_and_join_requests");
  const body = code(sql);

  it("only adds: nothing is dropped, renamed or rewritten", () => {
    expect(body).not.toMatch(/\bDROP\b/i);
    expect(body).not.toMatch(/\bRENAME\b/i);
    expect(body).not.toMatch(/^\s*UPDATE\b/im);
    expect(body).not.toMatch(/^\s*DELETE\b/im);
    expect(body).not.toMatch(/ALTER COLUMN/i);
  });

  it("can run twice: every create is guarded", () => {
    expect(body).toMatch(/ADD COLUMN IF NOT EXISTS "requireApproval" BOOLEAN NOT NULL DEFAULT false/);
    for (const table of ["Invite", "JoinRequest"]) expect(body).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    expect(body).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
    const enums = body.match(/CREATE TYPE/g) ?? [];
    const guardedEnums = body.match(/CREATE TYPE[^;]*;\s*EXCEPTION WHEN duplicate_object/g) ?? [];
    expect(guardedEnums).toHaveLength(enums.length);
    const keys = body.match(/ADD CONSTRAINT/g) ?? [];
    expect(body.match(/ADD CONSTRAINT[^;]*;\s*EXCEPTION WHEN duplicate_object/g) ?? []).toHaveLength(keys.length);
  });

  it("copies each old code as an invite that works for 14 days, and skips a code already copied", () => {
    const copy = body.slice(body.indexOf("INSERT INTO"));
    expect(copy).toContain(`INSERT INTO "Invite"`);
    expect(copy).toContain(`s."inviteCode"`);
    expect(copy).toContain("INTERVAL '14 days'");
    expect(copy).toMatch(/ON CONFLICT \("token"\) DO NOTHING/);
  });

  it("keeps Server.inviteCode, which the running version still reads", () => {
    expect(body).not.toMatch(/"inviteCode"[^;]*DROP/i);
    expect(body).not.toMatch(/ALTER TABLE "Server"[^;]*DROP/i);
  });

  it("states its dry-run queries", () => {
    expect(sql).toMatch(/Dry run/i);
    expect(sql).toMatch(/SELECT count\(\*\) FROM "Server" s WHERE NOT EXISTS/);
  });
});

describe("orphaned users and the live email", () => {
  const sql = sqlOf("_user_orphaned_and_live_email");
  const body = code(sql);

  it("adds the column guarded, and makes the new index before it drops the old one", () => {
    expect(body).toMatch(/ADD COLUMN IF NOT EXISTS "orphanedAt"/);
    const created = body.indexOf("User_email_live_key");
    const dropped = body.indexOf("User_email_key");
    expect(created).toBeGreaterThan(-1);
    expect(dropped).toBeGreaterThan(created);
    expect(body).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS "User_email_live_key"[^;]*WHERE "orphanedAt" IS NULL/);
    expect(body).toMatch(/DROP INDEX IF EXISTS "User_email_key"/);
  });

  it("states its dry-run queries", () => {
    expect(sql).toMatch(/Dry run/i);
  });
});
