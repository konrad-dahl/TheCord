// The parts of the search that need no database: how a typed query becomes the pieces of a tsquery, how a marked
// snippet becomes plain parts, the date and cursor reading, and the migration that adds the column and its index.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MARK_END,
  MARK_START,
  decodeCursor,
  encodeCursor,
  parseQuery,
  searchInput,
  searchParamsSchema,
  toSnippetParts,
} from "@/lib/search";

describe("parseQuery", () => {
  it("makes the last word a prefix lexeme and leaves the others as text", () => {
    expect(parseQuery("stove")).toEqual({ head: "", tail: "'stove':*" });
    expect(parseQuery("bring the stov")).toEqual({ head: "bring the", tail: "'stov':*" });
  });

  it("keeps å, ä and ö and lowercases", () => {
    expect(parseQuery("Smörgåsar")).toEqual({ head: "", tail: "'smörgåsar':*" });
    expect(parseQuery("ÖSTRA leden")).toEqual({ head: "ÖSTRA", tail: "'leden':*" });
    expect(parseQuery("åsen")?.tail).toBe("'åsen':*");
  });

  it("finds nothing to search for under two characters or without a word", () => {
    for (const q of ["", " ", "a", " a ", "**", "''", "()", "<@abc>", "<@abc> "]) expect(parseQuery(q)).toBeNull();
    expect(parseQuery("ab")).not.toBeNull();
    expect(parseQuery("a b")).not.toBeNull();
  });

  it("strips formatting markers and punctuation from the ends of the last word", () => {
    expect(parseQuery("**bold**")?.tail).toBe("'bold':*");
    expect(parseQuery("`code`")?.tail).toBe("'code':*");
    expect(parseQuery("really?!")?.tail).toBe("'really':*");
  });

  it("cuts mention tokens out", () => {
    expect(parseQuery("plan <@3fa85f64-5717-4562-b3fc-2c963f66afa6> stove")).toEqual({ head: "plan", tail: "'stove':*" });
  });

  it("cannot carry tsquery syntax into the tail: no quote or backslash survives", () => {
    for (const q of [`x' | 'y`, "a'b", "a\\b", `x'; DROP TABLE "Message"; --`, "foo:*&|!()<->"]) {
      const parsed = parseQuery(q);
      if (!parsed) continue;
      expect(parsed.tail).toMatch(/^'[^'\\]+':\*$/);
    }
  });

  it("takes at most the last eight words and 200 characters", () => {
    const parsed = parseQuery("one two three four five six seven eight nine ten");
    expect(parsed?.head.split(" ")).toEqual(["three", "four", "five", "six", "seven", "eight", "nine"]);
    expect(parsed?.tail).toBe("'ten':*");
    expect(parseQuery("x".repeat(500))?.tail.length).toBe(200 + 4);
  });
});

describe("toSnippetParts", () => {
  it("splits the database's marks into text and matched words", () => {
    expect(toSnippetParts(`Bring a ${MARK_START}stove${MARK_END} and ${MARK_START}pot${MARK_END}`)).toEqual([
      { text: "Bring a ", match: false },
      { text: "stove", match: true },
      { text: " and ", match: false },
      { text: "pot", match: true },
    ]);
  });

  it("gives plain text one part, and nothing none", () => {
    expect(toSnippetParts("no match")).toEqual([{ text: "no match", match: false }]);
    expect(toSnippetParts("")).toEqual([]);
  });

  it("treats markup in the text as text and never produces markup", () => {
    const parts = toSnippetParts(`<b>x</b> ${MARK_START}<script>alert(1)</script>${MARK_END} &amp;`);
    expect(parts).toEqual([
      { text: "<b>x</b> ", match: false },
      { text: "<script>alert(1)</script>", match: true },
      { text: " &amp;", match: false },
    ]);
  });

  it("runs an open mark to the end", () => {
    expect(toSnippetParts(`a ${MARK_START}b`)).toEqual([
      { text: "a ", match: false },
      { text: "b", match: true },
    ]);
  });
});

describe("the request", () => {
  it("reads the filters and treats an empty value as absent", () => {
    const input = searchInput(new URLSearchParams("q=stove&from=&channel=c1&before=2026-12-02&after=2026-12-01T08:00:00.000Z&other=1"));
    expect(input).toEqual({ q: "stove", channel: "c1", before: "2026-12-02", after: "2026-12-01T08:00:00.000Z" });
    const parsed = searchParamsSchema.parse(input);
    expect(parsed.before).toEqual(new Date("2026-12-02"));
    expect(parsed.after).toEqual(new Date("2026-12-01T08:00:00.000Z"));
    expect(parsed.from).toBeUndefined();
  });

  it("refuses a date that is not one", () => {
    for (const bad of ["yesterday", "2026-13-45", "12/01/2026", "1", "2026-12"]) {
      expect(searchParamsSchema.safeParse({ q: "x", before: bad }).success, bad).toBe(false);
    }
  });

  it("round-trips a cursor and refuses what is not one", () => {
    const cursor = { sentAt: new Date("2026-12-01T09:30:00.123Z"), sequence: 4, id: "7c9e6679-7425-40de-944b-e07fc1f90ae7" };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    for (const bad of ["", "abc", Buffer.from("[1,2]").toString("base64url"), Buffer.from('["a",1,"x"]').toString("base64url"), Buffer.from("[1,1.5,\"x\"]").toString("base64url")]) {
      expect(decodeCursor(bad), bad).toBeNull();
    }
  });
});

describe("the migration", () => {
  const sql = readFileSync(join(__dirname, "../../prisma/migrations/20261214210000_add_message_search/migration.sql"), "utf8");

  it("adds a generated tsvector column in the simple configuration and a GIN index on it", () => {
    expect(sql).toMatch(/ADD COLUMN "searchVector" tsvector\s+GENERATED ALWAYS AS \(to_tsvector\('simple'::regconfig,/);
    expect(sql).toContain("STORED");
    expect(sql).toMatch(/CREATE INDEX "Message_searchVector_idx" ON "Message" USING GIN \("searchVector"\)/);
  });

  it("cuts the mention tokens out of the indexed text and waits at most a few seconds for the table lock", () => {
    expect(sql).toContain("regexp_replace(\"content\", '<@[A-Za-z0-9_-]{1,64}>', ' ', 'g')");
    expect(sql).toMatch(/SET LOCAL lock_timeout = '\d+s'/);
  });

  it("changes no existing column and drops nothing", () => {
    expect(sql).not.toMatch(/DROP|ALTER COLUMN|DELETE|UPDATE/i);
  });
});
