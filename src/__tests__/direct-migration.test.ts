// The migration that replaced the unused Conversation and DirectMessage tables, and the schema the conversation must match (the
// app has no readable messages any more, so the schema has no DirectMessage). The
// guard is proved against a real database in the card's done note; here the file's own order and rules are checked,
// so a later edit cannot move a drop above the check or lose a rule.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(__dirname, "../../prisma/migrations/20261215090000_add_direct_messages/migration.sql"), "utf8");
const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");
const seed = readFileSync(join(__dirname, "../../prisma/preview-seed.sql"), "utf8");

const model = (name: string) => schema.match(new RegExp(`model ${name} \\{[\\s\\S]*?\\n\\}`))![0];

describe("the empty-table guard", () => {
  it("raises an exception when either old table holds a row", () => {
    expect(sql).toMatch(/IF EXISTS \(SELECT 1 FROM "Conversation"\) OR EXISTS \(SELECT 1 FROM "DirectMessage"\) THEN\s+RAISE EXCEPTION/);
  });

  it("runs before anything is dropped or created, so the exception rolls back an untouched database", () => {
    const guard = sql.indexOf("RAISE EXCEPTION");
    expect(guard).toBeGreaterThan(-1);
    for (const change of ['DROP TABLE "DirectMessage"', 'DROP TABLE "Conversation"', 'CREATE TABLE "Conversation"', 'CREATE TABLE "DirectMessage"']) {
      expect(sql.indexOf(change), change).toBeGreaterThan(guard);
    }
  });

  it("opens no transaction of its own, because Prisma runs the file as one", () => {
    expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT);/im);
  });

  it("drops the messages before their conversations", () => {
    expect(sql.indexOf('DROP TABLE "DirectMessage"')).toBeLessThan(sql.indexOf('DROP TABLE "Conversation"'));
  });
});

describe("the conversation", () => {
  it("is a unique ordered pair of two people", () => {
    expect(sql).toContain('CREATE UNIQUE INDEX "Conversation_userOneId_userTwoId_key" ON "Conversation"("userOneId", "userTwoId")');
    expect(sql).toMatch(/CHECK \("userOneId" COLLATE "C" < "userTwoId" COLLATE "C"\)/);
    expect(model("Conversation")).toContain("@@unique([userOneId, userTwoId])");
  });

  it("keeps a side as null when an account is deleted, so the other person keeps the conversation", () => {
    expect(sql).toMatch(/"Conversation_userOneId_fkey" FOREIGN KEY \("userOneId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/);
    expect(sql).toMatch(/"Conversation_userTwoId_fkey" FOREIGN KEY \("userTwoId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/);
    expect(sql).toMatch(/"userOneId" TEXT,\s+"userTwoId" TEXT,/);
  });
});

describe("the message", () => {
  it("has a unique clientId, sentAt and sequence like a channel message, and editedAt", () => {
    expect(sql).toContain('CREATE UNIQUE INDEX "DirectMessage_clientId_key" ON "DirectMessage"("clientId")');
    expect(sql).toMatch(/"sentAt" TIMESTAMP\(3\) NOT NULL,\s+"sequence" INTEGER NOT NULL/);
    expect(sql).toContain('"editedAt" TIMESTAMP(3)');
  });

  it("sets its author to null when the account is deleted and goes with its conversation", () => {
    expect(sql).toMatch(/"DirectMessage_authorId_fkey" FOREIGN KEY \("authorId"\) REFERENCES "User"\("id"\) ON DELETE SET NULL/);
    expect(sql).toMatch(/"DirectMessage_conversationId_fkey" FOREIGN KEY \("conversationId"\) REFERENCES "Conversation"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/"authorId" TEXT,/);
  });

  it("is indexed for the page in the conversation's order", () => {
    expect(sql).toContain('"DirectMessage_conversationId_sentAt_sequence_idx" ON "DirectMessage"("conversationId", "sentAt", "sequence")');
  });
});

describe("the read marker", () => {
  it("is one row per participant and conversation, and goes with either", () => {
    expect(sql).toContain('CREATE UNIQUE INDEX "ConversationRead_conversationId_userId_key" ON "ConversationRead"("conversationId", "userId")');
    expect(sql).toMatch(/"ConversationRead_conversationId_fkey" FOREIGN KEY \("conversationId"\) REFERENCES "Conversation"\("id"\) ON DELETE CASCADE/);
    expect(sql).toMatch(/"ConversationRead_userId_fkey" FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE/);
  });
});

describe("the preview seed", () => {
  it("names the smaller id of each conversation first", () => {
    const pairs = [...seed.matchAll(/\('00000000-0000-4000-8000-00000000d10\d', '([\w-]+)', '([\w-]+)'/g)];
    expect(pairs).toHaveLength(2);
    for (const [, one, two] of pairs) expect(one < two).toBe(true);
  });

  it("fills only tables the schema has, and writes no readable message", () => {
    const filled = [...seed.matchAll(/(?:INSERT INTO|UPDATE) "(\w+)"/g)].map((m) => m[1]);
    expect(filled.length).toBeGreaterThan(0);
    for (const table of filled) expect(schema, table).toMatch(new RegExp(`model ${table} \\{`));
    expect(filled).not.toContain("Message");
    expect(filled).not.toContain("DirectMessage");
  });
});
