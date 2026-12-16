// The migration that adds the Attachment table, and the schema it must match. A database is not started here; the
// file's own rules are checked, so a later edit cannot lose a cascade, a check or the additive shape that lets a deploy
// apply it before the container swap.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrations = join(__dirname, "../../prisma/migrations");
const name = readdirSync(migrations).find((entry) => entry.endsWith("_add_attachments"))!;
const sql = readFileSync(join(migrations, name, "migration.sql"), "utf8");
const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");

const model = (modelName: string) => schema.match(new RegExp(`model ${modelName} \\{[\\s\\S]*?\\n\\}`))![0];
const statements = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");

describe("the migration is additive", () => {
  it("comes after the migrations that were there before it", () => {
    const names = readdirSync(migrations).filter((entry) => /^\d{14}_/.test(entry)).sort();
    const before = names.filter((entry) => entry.endsWith("_add_direct_messages") || entry.endsWith("_add_message_search"));
    expect(before).toHaveLength(2);
    for (const earlier of before) expect(names.indexOf(earlier)).toBeLessThan(names.indexOf(name));
  });

  it("creates one table and changes nothing that exists, so the running version is untouched until the swap", () => {
    expect(statements.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(statements).toContain('CREATE TABLE "Attachment"');
    expect(statements).not.toMatch(/^\s*(DROP|TRUNCATE|DELETE FROM|UPDATE|INSERT)\b/im);
    // Every ALTER is on the new table (its foreign keys), none on a table that exists
    const altered = [...statements.matchAll(/ALTER TABLE "(\w+)"/g)].map((match) => match[1]);
    expect(altered.length).toBeGreaterThan(0);
    expect(new Set(altered)).toEqual(new Set(["Attachment"]));
  });

  it("opens no transaction of its own, because Prisma runs the file as one", () => {
    expect(statements).not.toMatch(/^\s*(BEGIN|COMMIT);/im);
  });
});

describe("the table", () => {
  it("belongs to exactly one place: a channel or a conversation", () => {
    expect(statements).toMatch(/CONSTRAINT "Attachment_one_place" CHECK \(\("channelId" IS NULL\) <> \("conversationId" IS NULL\)\)/);
  });

  it("puts a file only on a message of its own kind of place, and never on two", () => {
    expect(statements).toContain('"messageId" IS NULL OR "channelId" IS NOT NULL');
    expect(statements).toContain('"directMessageId" IS NULL OR "conversationId" IS NOT NULL');
    expect(statements).toContain('"messageId" IS NULL OR "directMessageId" IS NULL');
  });

  it("takes the row with its message, channel, conversation or uploader", () => {
    for (const column of ["uploaderId", "channelId", "conversationId", "messageId", "directMessageId"]) {
      expect(statements, column).toMatch(new RegExp(`"Attachment_${column}_fkey" FOREIGN KEY \\("${column}"\\) REFERENCES "\\w+"\\("id"\\) ON DELETE CASCADE`));
    }
  });

  it("is indexed for the lookups the routes make", () => {
    for (const column of ["messageId", "directMessageId", "uploaderId", "channelId", "conversationId", "createdAt"]) {
      expect(statements, column).toContain(`CREATE INDEX "Attachment_${column}_idx" ON "Attachment"("${column}")`);
    }
  });

  it("stores no bytes and no path: a name, a type, a size and the owners", () => {
    const table = statements.match(/CREATE TABLE "Attachment" \(([\s\S]*?)\n\);/)![1];
    const columns = [...table.matchAll(/^\s+"(\w+)" /gm)].map((match) => match[1]);
    expect(columns).toEqual(["id", "fileName", "contentType", "size", "uploaderId", "channelId", "conversationId", "messageId", "directMessageId", "createdAt"]);
  });
});

describe("the schema agrees with it", () => {
  const attachment = model("Attachment");

  it("has the same columns and the same cascades", () => {
    for (const relation of ["uploader", "channel", "conversation", "message", "directMessage"]) {
      expect(attachment, relation).toMatch(new RegExp(`${relation}\\s+\\w+\\??\\s+@relation\\(fields: \\[\\w+\\], references: \\[id\\], onDelete: Cascade\\)`));
    }
    expect(attachment).toMatch(/size\s+Int/);
  });

  it("is listed on each side of its relations", () => {
    for (const owner of ["User", "Channel", "Message", "Conversation", "DirectMessage"]) {
      expect(model(owner), owner).toMatch(/attachments\s+Attachment\[\]/);
    }
  });

  it("holds no column for the file's bytes or for the type a client sent", () => {
    const fields = attachment
      .split("\n")
      .map((line) => line.trim().match(/^(\w+)\s+\w+/)?.[1])
      .filter((field): field is string => Boolean(field) && field !== "model");
    expect(fields).toEqual(["id", "fileName", "contentType", "size", "uploaderId", "uploader", "channelId", "channel", "conversationId", "conversation", "messageId", "message", "directMessageId", "directMessage", "e2ee", "e2eeSentAt", "createdAt"]);
  });
});
