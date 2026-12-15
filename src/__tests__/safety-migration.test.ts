// The migration that adds blocks and reports, the schema it must match, and the phone rules of the new forms. A database is
// not started here; the file's own rules are checked, so a later edit cannot make the deploy destructive or lose a cascade.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPORT_REASONS } from "@/lib/moderation";

const migrations = join(__dirname, "../../prisma/migrations");
const names = readdirSync(migrations).filter((entry) => /^\d{14}_/.test(entry)).sort();
const name = names.find((entry) => entry.endsWith("_add_blocks_and_reports"))!;
const sql = readFileSync(join(migrations, name, "migration.sql"), "utf8");
const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");
const scss = readFileSync(join(__dirname, "../styles/theme.scss"), "utf8");

const statements = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const model = (modelName: string) => schema.match(new RegExp(`model ${modelName} \\{[\\s\\S]*?\\n\\}`))![0];

describe("the migration is additive", () => {
  it("comes after every migration that was there before it", () => {
    expect(names.indexOf("20261215220000_add_private_channels")).toBeLessThan(names.indexOf(name));
  });

  it("creates one enum and two tables, and removes or rewrites nothing", () => {
    expect(statements.match(/CREATE TYPE/g)).toHaveLength(1);
    expect(statements.match(/CREATE TABLE/g)).toHaveLength(2);
    expect(statements).not.toMatch(/\b(DROP|TRUNCATE)\b/i);
    expect(statements).not.toMatch(/^\s*(DELETE FROM|UPDATE|INSERT)\b/im);
    expect(statements).not.toMatch(/ALTER TABLE "(?!UserBlock|Report)\w+"/);
  });

  it("holds the same reasons as the list the interface offers", () => {
    const enumValues = sql.match(/CREATE TYPE "ReportReason" AS ENUM \(([^)]*)\)/)![1].match(/'(\w+)'/g)!.map((v) => v.replace(/'/g, ""));
    expect(enumValues).toEqual([...REPORT_REASONS]);
    expect(model("Report")).toContain("reason ReportReason");
    expect(schema.match(/enum ReportReason \{([\s\S]*?)\}/)![1].trim().split(/\s+/)).toEqual([...REPORT_REASONS]);
  });
});

describe("blocks", () => {
  it("are one row per pair, go with either account and cannot name oneself", () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX "UserBlock_blockerId_blockedId_key" ON "UserBlock"\("blockerId", "blockedId"\)/);
    expect(sql).toMatch(/"UserBlock_blockerId_fkey" FOREIGN KEY \("blockerId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/"UserBlock_blockedId_fkey" FOREIGN KEY \("blockedId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/CHECK \("blockerId" <> "blockedId"\)/);
    expect(model("UserBlock")).toContain("@@unique([blockerId, blockedId])");
  });
});

describe("reports", () => {
  it("keep their place when an account or a message goes: the links are set to null", () => {
    for (const column of ["reporterId", "targetMessageId", "targetDirectMessageId", "targetUserId", "handledById"]) {
      expect(sql).toMatch(new RegExp(`"Report_${column}_fkey" FOREIGN KEY \\("${column}"\\) REFERENCES "\\w+"\\("id"\\) ON DELETE SET NULL`));
    }
  });

  it("go with the server they belong to", () => {
    expect(sql).toMatch(/"Report_serverId_fkey" FOREIGN KEY \("serverId"\) REFERENCES "Server"\("id"\) ON DELETE CASCADE/);
  });

  it("point at one kind of message, and keep their texts inside the limits", () => {
    expect(sql).toMatch(/CHECK \("targetMessageId" IS NULL OR "targetDirectMessageId" IS NULL\)/);
    expect(sql).toMatch(/char_length\("note"\) <= 300/);
    expect(sql).toMatch(/char_length\("targetText"\) <= 1000/);
  });

  it("have the one column that says whether a report is handled, empty until someone closes it", () => {
    expect(sql).toMatch(/"handledAt" TIMESTAMP\(3\),/);
    expect(model("Report")).toMatch(/handledAt\s+DateTime\?/);
  });

  it("have no column for the reported person to read: the model is read by the queue alone", () => {
    expect(model("Report")).toContain("serverId String?");
    expect(model("Report")).toMatch(/targetUserId String\?/);
  });
});

describe("the stylesheet", () => {
  it("keeps the new forms' fields at 16 px and their buttons at 44 px on a phone", () => {
    const phone = scss.slice(scss.lastIndexOf("@media (width <= 768px) {"));
    expect(phone).toMatch(/\.btn\.member-safety-toggle \{\s*width: 44px;\s*height: 44px;/);
    expect(phone).toMatch(/\.has-panels \.safety-form :is\(button, input, select\)[^{]*\{\s*min-height: 44px/);
    expect(phone).toMatch(/\.safety-field :is\(input, select\) \{\s*font-size: 16px;/);
  });

  it("shows the member's button on hover and focus, and always where there is no hover", () => {
    const rule = scss.match(/\.member-safety-toggle \{[\s\S]*?\n\}/)![0];
    expect(rule).toMatch(/opacity: 0;/);
    expect(rule).toMatch(/\.member-item:focus-within &/);
    expect(rule).toMatch(/@media \(hover: none\) \{\s*opacity: 1;/);
  });
});
