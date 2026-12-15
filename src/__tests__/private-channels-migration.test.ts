// The migration that adds private channels, and the schema it must match. A database is not started here; the file's own
// rules are checked, so a later edit cannot turn a public channel private, lose a cascade or make the deploy destructive.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrations = join(__dirname, "../../prisma/migrations");
const names = readdirSync(migrations).filter((entry) => /^\d{14}_/.test(entry)).sort();
const name = names.find((entry) => entry.endsWith("_add_private_channels"))!;
const sql = readFileSync(join(migrations, name, "migration.sql"), "utf8");
const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");

const model = (modelName: string) => schema.match(new RegExp(`model ${modelName} \\{[\\s\\S]*?\\n\\}`))![0];
const statements = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");

describe("the migration is additive", () => {
  it("comes after every migration that was there before it, and the notification settings come later", () => {
    expect(names.indexOf(name)).toBeLessThan(names.indexOf("20261215231000_add_notification_settings"));
    expect(names.indexOf("20261215190000_member_unique_per_server")).toBeLessThan(names.indexOf(name));
  });

  it("adds one column and one table, and removes or rewrites nothing", () => {
    expect(statements.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(statements.match(/ADD COLUMN/g)).toHaveLength(1);
    expect(statements).not.toMatch(/^\s*(DROP|TRUNCATE|DELETE FROM|UPDATE|INSERT)\b/im);
    expect(statements).not.toMatch(/\bDROP\b/i);
  });

  it("opens no transaction of its own, because Prisma runs the file as one", () => {
    expect(statements).not.toMatch(/^\s*(BEGIN|COMMIT);/im);
  });

  it("gives up waiting for a lock after five seconds, so the site is never held up", () => {
    expect(statements).toContain("SET LOCAL lock_timeout = '5s'");
  });
});

describe("the flag", () => {
  it("is false for every channel that exists, so every channel stays public", () => {
    expect(statements).toContain('ALTER TABLE "Channel" ADD COLUMN "isPrivate" BOOLEAN NOT NULL DEFAULT false');
  });

  it("is in the schema with the same default", () => {
    expect(model("Channel")).toMatch(/isPrivate\s+Boolean\s+@default\(false\)/);
  });
});

describe("the list of who reads a private channel", () => {
  it("is one row for each channel and member, never twice", () => {
    expect(statements).toContain('CONSTRAINT "ChannelMember_pkey" PRIMARY KEY ("channelId","memberId")');
    expect(model("ChannelMember")).toContain("@@id([channelId, memberId])");
  });

  it("goes with the channel and with the membership, so a removed member or a deleted channel leaves no row to read from", () => {
    expect(statements).toMatch(/"ChannelMember_channelId_fkey" FOREIGN KEY \("channelId"\) REFERENCES "Channel"\("id"\) ON DELETE CASCADE/);
    expect(statements).toMatch(/"ChannelMember_memberId_fkey" FOREIGN KEY \("memberId"\) REFERENCES "Member"\("id"\) ON DELETE CASCADE/);
    const table = model("ChannelMember");
    expect(table).toMatch(/channel\s+Channel\s+@relation\(fields: \[channelId\], references: \[id\], onDelete: Cascade\)/);
    expect(table).toMatch(/member\s+Member\s+@relation\(fields: \[memberId\], references: \[id\], onDelete: Cascade\)/);
  });

  it("is found by member as well, for the channels one person reads", () => {
    expect(statements).toContain('CREATE INDEX "ChannelMember_memberId_idx" ON "ChannelMember"("memberId")');
    expect(model("ChannelMember")).toContain("@@index([memberId])");
  });

  it("is reachable from both ends in the schema", () => {
    expect(model("Channel")).toMatch(/members\s+ChannelMember\[\]/);
    expect(model("Member")).toMatch(/channelAccess\s+ChannelMember\[\]/);
  });
});
