// The migration that adds the moderation tables, and the schema it must match. A database is not started here; the file's
// own rules are checked, so a later edit cannot lose a unique pair, a cascade or the additive shape that lets a deploy
// apply it before the container swap.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrations = join(__dirname, "../../prisma/migrations");
const name = readdirSync(migrations).find((entry) => entry.endsWith("_add_moderation"))!;
const sql = readFileSync(join(migrations, name, "migration.sql"), "utf8");
const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");

const model = (modelName: string) => schema.match(new RegExp(`model ${modelName} \\{[\\s\\S]*?\\n\\}`))![0];
const statements = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const columnsOf = (table: string) =>
  [...statements.match(new RegExp(`CREATE TABLE "${table}" \\(([\\s\\S]*?)\\n\\);`))![1].matchAll(/^\s+"(\w+)" /gm)].map((match) => match[1]);

describe("the migration is additive", () => {
  it("comes after the attachments migration and every one before it", () => {
    const names = readdirSync(migrations).filter((entry) => /^\d{14}_/.test(entry)).sort();
    expect(names.indexOf(name)).toBeGreaterThan(names.indexOf(names.find((entry) => entry.endsWith("_add_attachments"))!));
  });

  it("creates one enum and three tables, and changes nothing that exists, so the running version is untouched until the swap", () => {
    expect(statements.match(/CREATE TYPE/g)).toHaveLength(1);
    expect(statements.match(/CREATE TABLE/g)).toHaveLength(3);
    for (const table of ["Ban", "Timeout", "AuditEntry"]) expect(statements).toContain(`CREATE TABLE "${table}"`);
    expect(statements).not.toMatch(/^\s*(DROP|TRUNCATE|DELETE FROM|UPDATE|INSERT)\b/im);
    // Every ALTER is on a new table (its foreign keys), none on a table that exists
    const altered = [...statements.matchAll(/ALTER TABLE "(\w+)"/g)].map((match) => match[1]);
    expect(new Set(altered)).toEqual(new Set(["Ban", "Timeout", "AuditEntry"]));
  });

  it("opens no transaction of its own, because Prisma runs the file as one", () => {
    expect(statements).not.toMatch(/^\s*(BEGIN|COMMIT);/im);
  });

  it("names every action an entry can hold", () => {
    expect(statements).toContain(`CREATE TYPE "ModerationAction" AS ENUM ('KICK', 'BAN', 'UNBAN', 'TIMEOUT', 'TIMEOUT_LIFTED', 'MESSAGE_DELETE')`);
  });
});

describe("the tables", () => {
  it("holds one ban and one timeout for a person in a server", () => {
    expect(statements).toContain('CREATE UNIQUE INDEX "Ban_serverId_userId_key" ON "Ban"("serverId", "userId")');
    expect(statements).toContain('CREATE UNIQUE INDEX "Timeout_serverId_userId_key" ON "Timeout"("serverId", "userId")');
  });

  it("goes with the server, and a ban and a timeout with the account they apply to", () => {
    for (const table of ["Ban", "Timeout", "AuditEntry"]) {
      expect(statements, table).toMatch(new RegExp(`"${table}_serverId_fkey" FOREIGN KEY \\("serverId"\\) REFERENCES "Server"\\("id"\\) ON DELETE CASCADE`));
    }
    for (const table of ["Ban", "Timeout"]) {
      expect(statements, table).toMatch(new RegExp(`"${table}_userId_fkey" FOREIGN KEY \\("userId"\\) REFERENCES "User"\\("id"\\) ON DELETE CASCADE`));
    }
  });

  it("keeps the log when an account goes: the people in it are set to null, so no name is kept", () => {
    expect(statements).toMatch(/"AuditEntry_actorId_fkey" FOREIGN KEY \("actorId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/);
    expect(statements).toMatch(/"AuditEntry_targetId_fkey" FOREIGN KEY \("targetId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/);
    expect(statements).toMatch(/"Ban_bannedById_fkey" FOREIGN KEY \("bannedById"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/);
    expect(statements).toMatch(/"Timeout_issuedById_fkey" FOREIGN KEY \("issuedById"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/);
  });

  it("indexes the log for the page that reads it, newest first", () => {
    expect(statements).toContain('CREATE INDEX "AuditEntry_serverId_createdAt_idx" ON "AuditEntry"("serverId", "createdAt")');
  });

  it("stores the facts and no copy of a name or of a message", () => {
    expect(columnsOf("Ban")).toEqual(["id", "serverId", "userId", "role", "reason", "bannedById", "createdAt"]);
    expect(columnsOf("Timeout")).toEqual(["id", "serverId", "userId", "until", "reason", "issuedById", "createdAt"]);
    expect(columnsOf("AuditEntry")).toEqual(["id", "serverId", "action", "actorId", "targetId", "reason", "durationSeconds", "createdAt"]);
  });

  it("requires the reason of a ban and a timeout, and leaves it empty for the actions that take none", () => {
    expect(statements).toMatch(/CREATE TABLE "Ban" \([\s\S]*?"reason" TEXT NOT NULL/);
    expect(statements).toMatch(/CREATE TABLE "Timeout" \([\s\S]*?"reason" TEXT NOT NULL/);
    expect(statements).toMatch(/CREATE TABLE "AuditEntry" \([\s\S]*?"reason" TEXT,/);
  });
});

describe("the schema agrees with it", () => {
  it("has the unique pairs and the cascades", () => {
    expect(model("Ban")).toContain("@@unique([serverId, userId])");
    expect(model("Timeout")).toContain("@@unique([serverId, userId])");
    expect(model("AuditEntry")).toContain("@@index([serverId, createdAt])");
    for (const owner of ["Ban", "Timeout", "AuditEntry"]) {
      expect(model(owner), owner).toMatch(/server\s+Server\s+@relation\(fields: \[serverId\], references: \[id\], onDelete: Cascade\)/);
    }
  });

  it("is listed on each side of its relations", () => {
    expect(model("Server")).toMatch(/bans\s+Ban\[\]/);
    expect(model("Server")).toMatch(/timeouts\s+Timeout\[\]/);
    expect(model("Server")).toMatch(/auditEntries\s+AuditEntry\[\]/);
    expect(model("User")).toMatch(/auditAsActor\s+AuditEntry\[\]/);
    expect(model("User")).toMatch(/auditAsTarget\s+AuditEntry\[\]/);
  });
});
