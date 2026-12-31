// @vitest-environment node
// The server has no place for a readable message: no route takes, lists or searches one, no table of the schema holds one and no code
// reaches for the tables they used to be in. Those tables stay in the database until a later release drops them, so this is what keeps
// the version in between from writing to them.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : walk(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
const TABLES = ["Message", "DirectMessage", "MessageEdit", "Reaction", "Mention"];

describe("a readable message", () => {
  it("has no route: nothing under /api outside the encrypted groups is about messages, reactions, pins, edits, a search or a read marker", () => {
    const api = path.join(root, "src/app/api");
    const routes = walk(api).filter((file) => path.basename(file) === "route.ts").map((file) => path.relative(api, path.dirname(file)));
    expect(routes.length).toBeGreaterThan(50);
    const gone = ["messages", "reactions", "pin", "pins", "edits", "search", "read", "unread", "purge"];
    expect(routes.filter((route) => route.split(path.sep).some((part) => gone.includes(part)))).toEqual([path.join("e2ee", "groups", "[groupId]", "messages")]);
  });

  it("has no table in the schema, and no column that pointed at one or held a name or a text", () => {
    const schema = readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");
    for (const table of TABLES) expect(schema, table).not.toMatch(new RegExp(`^model ${table} \\{`, "m"));
    expect(schema).not.toMatch(/^\s+(messageId|directMessageId|targetMessageId|targetDirectMessageId|targetText|fileName|contentType|searchVector)\s/m);
  });

  it("is read and written by no code, through the client or through SQL", () => {
    const sql = new RegExp(`(?:FROM|INTO|UPDATE|JOIN|TABLE)\\s+"(?:${TABLES.join("|")})"`);
    const found = [...walk(path.join(root, "src")), path.join(root, "prisma/preview-seed.sql")].filter((file) => {
      const text = readFileSync(file, "utf8");
      return /\b(?:prisma|tx|db)\.(?:message|directMessage|messageEdit|reaction|mention)\b/.test(text) || sql.test(text);
    });
    expect(found.map((file) => path.relative(root, file))).toEqual([]);
  });
});
