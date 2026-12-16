// @vitest-environment node
// The migration of the cut-over runs before the container swap, so it must leave the running version working: it only adds two
// nullable columns and two values of an enum, and each statement can run twice.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(__dirname, "../../prisma/migrations");
const name = readdirSync(dir).find((e) => e.endsWith("_server_e2ee_cutover"));
const body = readFileSync(join(dir, name!, "migration.sql"), "utf8").replace(/^--.*$/gm, "");

describe("the cut-over migration", () => {
  it("adds two nullable columns to Server and two audit actions, and nothing else", () => {
    expect(name).toBeDefined();
    expect([...body.matchAll(/ALTER TABLE "(\w+)" ADD COLUMN IF NOT EXISTS "(\w+)" ([A-Z0-9()]+)/g)].map((m) => m.slice(1, 4).join(" "))).toEqual([
      "Server e2eeEnabledAt TIMESTAMP(3)",
      "Server legacyPurgedAt TIMESTAMP(3)",
    ]);
    expect([...body.matchAll(/ADD VALUE IF NOT EXISTS '(\w+)'/g)].map((m) => m[1])).toEqual(["E2EE_SWITCH", "LEGACY_PURGE"]);
    expect(body).not.toMatch(/NOT NULL|DEFAULT|\bDROP\b|\bRENAME\b|^\s*UPDATE\b|^\s*DELETE\b|CREATE (TABLE|INDEX)/im);
  });
});
