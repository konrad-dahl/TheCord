// @vitest-environment node
// GET /api/servers/[id]/search through the real route and the real rbac.ts, over an in-memory database
// (fake-search-db.ts). The full-text match itself is the database's: the fake does what the SQL does, so these tests
// cover what the route adds: who may search, how the query and the filters are read, paging, and what a hit looks like.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_PAGE_SIZE } from "@/lib/search";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSearchDb } = await import("./fake-search-db");
  return { db: createFakeSearchDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/search-db", () => ({ searchRows: db.searchRowsLike }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { GET } from "@/app/api/servers/[id]/search/route";

const as = (userId: string | null) => {
  session.userId = userId;
};

async function search(userId: string | null, query: Record<string, string>, serverId = "s1") {
  as(userId);
  const url = new URL("http://localhost/api/servers/x/search");
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const res = await GET(new NextRequest(url), { params: Promise.resolve({ id: serverId }) });
  return { status: res.status, body: await res.json() };
}

/** The text of every part of a hit's snippet, with the matched words in [brackets]. */
const marked = (hit: { snippet: { text: string; match: boolean }[] }) =>
  hit.snippet.map((p) => (p.match ? `[${p.text}]` : p.text)).join("");

beforeEach(() => {
  db.reset();
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", "Carla");
  db.addUser("dmitri", "Dmitri");
  db.addChannel("c1", "s1", "general");
  db.addChannel("c2", "s1", "routes");
  db.addChannel("x1", "s2", "secrets");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s1");
  db.join("carla", "s1");
  db.join("dmitri", "s2", "OWNER");
  db.join("alice", "s2");
});

describe("who may search", () => {
  it("answers 401 to nobody", async () => {
    expect((await search(null, { q: "stove" })).status).toBe(401);
  });

  it("answers 403 to someone who is not a member of the server", async () => {
    db.post("c1", "alice", "the stove is packed");
    const { status, body } = await search("dmitri", { q: "stove" });
    expect(status).toBe(403);
    expect(body.error).toBe("You are not a member of this server");
    expect(db.searchRowsLike).not.toHaveBeenCalled();
  });

  it("finds nothing of this server for a member of another server, even by naming a channel of this one", async () => {
    db.post("c1", "alice", "the stove is packed");
    db.post("x1", "dmitri", "the stove is a secret");
    const own = await search("dmitri", { q: "stove" }, "s2");
    expect(own.body.results).toHaveLength(1);
    expect(own.body.results[0].channel.name).toBe("secrets");

    // Asking server s2 for a channel and a person of s1 gets nothing: the search is scoped to the server in the address
    const crossed = await search("dmitri", { q: "stove", channel: "c1", from: "alice" }, "s2");
    expect(crossed.body.results).toEqual([]);
    expect(db.searchRowsLike).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ serverId: "s2" }));
  });

  it("searches every channel of the server", async () => {
    db.post("c1", "alice", "the stove is packed");
    db.post("c2", "bob", "bring the stove to the hut");
    const { body } = await search("carla", { q: "stove" });
    expect(body.results.map((r: { channel: { name: string } }) => r.channel.name).sort()).toEqual(["general", "routes"]);
  });
});

describe("the query", () => {
  it("returns nothing for a query shorter than two characters, without asking the database", async () => {
    db.post("c1", "alice", "a word");
    for (const q of ["", "a", " a ", "  ", "**", "'"]) {
      expect((await search("bob", { q })).body).toEqual({ results: [], nextCursor: null });
    }
    expect(db.searchRowsLike).not.toHaveBeenCalled();
    expect((await search("bob", { q: "wo" })).body.results).toHaveLength(1);
  });

  it("matches Swedish words with å, ä and ö, in any case", async () => {
    db.post("c1", "alice", "Östra leden är stängd, vi tar västra över åsen idag.");
    for (const q of ["östra", "ÖSTRA", "stängd", "västra över", "åsen", "är", "idag"]) {
      expect((await search("bob", { q })).body.results, q).toHaveLength(1);
    }
    expect((await search("bob", { q: "ostra" })).body.results).toHaveLength(0);
  });

  it("matches the last word as a prefix, so results come while typing, and the other words whole", async () => {
    db.post("c1", "alice", "Jag tar med termos och smörgåsar");
    expect((await search("bob", { q: "smör" })).body.results).toHaveLength(1);
    expect((await search("bob", { q: "tar smörg" })).body.results).toHaveLength(1);
    expect((await search("bob", { q: "ta smörgåsar" })).body.results).toHaveLength(0);
    expect((await search("bob", { q: "smörgåsarna" })).body.results).toHaveLength(0);
  });

  it("requires every word, in any order", async () => {
    db.post("c1", "alice", "the stove is in the hut");
    db.post("c1", "alice", "the lantern is in the hut");
    expect((await search("bob", { q: "hut stove" })).body.results).toHaveLength(1);
    expect((await search("bob", { q: "the hut" })).body.results).toHaveLength(2);
  });

  it("leaves mention tokens and formatting markers out of the search", async () => {
    db.post("c1", "alice", "**bold** plan for <@bob> with `code`");
    expect((await search("carla", { q: "bold" })).body.results).toHaveLength(1);
    expect((await search("carla", { q: "**bold**" })).body.results).toHaveLength(1);
    expect((await search("carla", { q: "code" })).body.results).toHaveLength(1);
    // The id inside the token is not text
    expect((await search("carla", { q: "bob" })).body.results).toHaveLength(0);
    expect((await search("carla", { q: "plan <@bob>" })).body.results).toHaveLength(1);
  });
});

describe("a hit", () => {
  it("carries the message in the public shape, its channel and a snippet with the matched words marked", async () => {
    db.post("c2", "alice", "Bring a stove and one pot.");
    const { body } = await search("bob", { q: "stove" });
    expect(body.results).toHaveLength(1);
    const hit = body.results[0];
    expect(hit.channel).toEqual({ id: "c2", name: "routes" });
    expect(hit.message).toMatchObject({ content: "Bring a stove and one pot.", channelId: "c2", serverId: "s1" });
    expect(hit.message.member.user).toEqual({ id: "alice", name: "Alice", avatarId: null });
    expect(marked(hit)).toBe("Bring a [stove] and one pot.");
    expect(JSON.stringify(body)).not.toContain("@example.test");
  });

  it("holds no markup from the message in the snippet: every part is text", async () => {
    db.post("c1", "alice", `<script>alert("x")</script> <img src=x onerror=alert(1)> look at the <mark>stove</mark> &amp; <b>pot</b>`);
    const { body } = await search("bob", { q: "stove" });
    const hit = body.results[0];
    // The parts are plain strings; the control characters the database marks with never reach the client
    expect(hit.snippet.every((p: { text: unknown; match: unknown }) => typeof p.text === "string" && typeof p.match === "boolean")).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/[\u0001\u0002]/);
    expect(hit.snippet.filter((p: { match: boolean }) => p.match).map((p: { text: string }) => p.text)).toEqual(["stove"]);
    // What the author typed is still there, as text for the browser to escape
    expect(hit.snippet.map((p: { text: string }) => p.text).join("")).toContain("<script>");
    expect(Object.keys(hit).sort()).toEqual(["channel", "message", "snippet"]);
  });

  it("leaves the mention token out of the snippet", async () => {
    db.post("c1", "alice", "stove is yours <@bob> for the day");
    const { body } = await search("carla", { q: "stove" });
    expect(marked(body.results[0])).not.toContain("<@");
  });

  it("lists a message whose account is gone as written by nobody, and never says who", async () => {
    db.post("c1", "bob", "my stove, my rules");
    db.post("c1", null, "left behind: the stove");
    const { body } = await search("carla", { q: "stove" });
    expect(body.results).toHaveLength(2);
    const gone = body.results.find((r: { message: { content: string } }) => r.message.content.startsWith("left behind"));
    expect(gone.message.member).toBeNull();
    expect(gone.message.memberId).toBeNull();
    expect(JSON.stringify(gone)).not.toMatch(/bob|alice|@example/i);
  });

  it("does not match an anonymised message to any author", async () => {
    db.post("c1", null, "left behind: the stove");
    expect((await search("carla", { q: "stove", from: "bob" })).body.results).toEqual([]);
    expect((await search("carla", { q: "stove", from: "" })).body.results).toHaveLength(1);
  });
});

describe("the filters", () => {
  beforeEach(() => {
    db.post("c1", "alice", "stove one", 10);
    db.post("c1", "bob", "stove two", 20);
    db.post("c2", "alice", "stove three", 30);
    db.post("c2", "bob", "stove four", 40);
  });

  const texts = (body: { results: { message: { content: string } }[] }) => body.results.map((r) => r.message.content);

  it("lists newest first", async () => {
    expect(texts((await search("carla", { q: "stove" })).body)).toEqual(["stove four", "stove three", "stove two", "stove one"]);
  });

  it("from: what one person wrote", async () => {
    expect(texts((await search("carla", { q: "stove", from: "alice" })).body)).toEqual(["stove three", "stove one"]);
    expect((await search("carla", { q: "stove", from: "nobody" })).body.results).toEqual([]);
  });

  it("channel: one channel", async () => {
    expect(texts((await search("carla", { q: "stove", channel: "c1" })).body)).toEqual(["stove two", "stove one"]);
    expect((await search("carla", { q: "stove", channel: "nope" })).body.results).toEqual([]);
  });

  it("before is exclusive and after is inclusive", async () => {
    const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 9, 0) + minutes * 60_000).toISOString();
    expect(texts((await search("carla", { q: "stove", before: at(30) })).body)).toEqual(["stove two", "stove one"]);
    expect(texts((await search("carla", { q: "stove", after: at(30) })).body)).toEqual(["stove four", "stove three"]);
    expect(texts((await search("carla", { q: "stove", after: at(20), before: at(40) })).body)).toEqual(["stove three", "stove two"]);
  });

  it("reads a date without a time as the start of that day (UTC)", async () => {
    expect((await search("carla", { q: "stove", after: "2026-12-02" })).body.results).toEqual([]);
    expect((await search("carla", { q: "stove", before: "2026-12-02" })).body.results).toHaveLength(4);
    expect((await search("carla", { q: "stove", after: "2026-12-01", before: "2026-12-02" })).body.results).toHaveLength(4);
  });

  it("combines every filter", async () => {
    const body = (await search("carla", { q: "stove", from: "bob", channel: "c2", after: "2026-12-01" })).body;
    expect(texts(body)).toEqual(["stove four"]);
  });

  it("answers 400 to a date that is not one, and to a cursor this server did not make", async () => {
    expect((await search("carla", { q: "stove", before: "yesterday" })).status).toBe(400);
    expect((await search("carla", { q: "stove", after: "2026-13-45" })).status).toBe(400);
    expect((await search("carla", { q: "stove", cursor: "not-a-cursor" })).status).toBe(400);
  });
});

describe("paging", () => {
  it("gives 25 a page, newest first, and a cursor to the next until the last page", async () => {
    for (let i = 1; i <= 60; i++) db.post(i % 2 ? "c1" : "c2", i % 3 ? "alice" : "bob", `stove number ${i}`, i);

    const first = await search("carla", { q: "stove" });
    expect(first.body.results).toHaveLength(SEARCH_PAGE_SIZE);
    expect(first.body.results[0].message.content).toBe("stove number 60");
    expect(first.body.results[24].message.content).toBe("stove number 36");
    expect(first.body.nextCursor).toEqual(expect.any(String));

    const second = await search("carla", { q: "stove", cursor: first.body.nextCursor });
    expect(second.body.results).toHaveLength(SEARCH_PAGE_SIZE);
    expect(second.body.results[0].message.content).toBe("stove number 35");
    expect(second.body.nextCursor).toEqual(expect.any(String));

    const third = await search("carla", { q: "stove", cursor: second.body.nextCursor });
    expect(third.body.results).toHaveLength(10);
    expect(third.body.results[9].message.content).toBe("stove number 1");
    expect(third.body.nextCursor).toBeNull();

    const ids = [...first.body.results, ...second.body.results, ...third.body.results].map((r: { message: { id: string } }) => r.message.id);
    expect(new Set(ids).size).toBe(60);
  });

  it("has no next page when the hits fill exactly one", async () => {
    for (let i = 1; i <= SEARCH_PAGE_SIZE; i++) db.post("c1", "alice", `stove ${i}`, i);
    const { body } = await search("carla", { q: "stove" });
    expect(body.results).toHaveLength(SEARCH_PAGE_SIZE);
    expect(body.nextCursor).toBeNull();
  });

  it("keeps the filters when the next page is asked for", async () => {
    for (let i = 1; i <= 40; i++) db.post("c1", i <= 30 ? "alice" : "bob", `stove ${i}`, i);
    const first = await search("carla", { q: "stove", from: "alice" });
    expect(first.body.results).toHaveLength(25);
    const second = await search("carla", { q: "stove", from: "alice", cursor: first.body.nextCursor });
    expect(second.body.results).toHaveLength(5);
    expect(second.body.nextCursor).toBeNull();
  });
});

describe("a person who was kicked or banned, and one who deleted the account", () => {
  it("keeps the author id and the name on what they wrote, and finds it by author", async () => {
    db.post("c1", "bob", "my stove, my rules");
    db.remove("bob", "s1");
    const { body } = await search("carla", { q: "stove" });
    const hit = body.results[0].message;
    expect(hit.member).toBeNull();
    expect(hit.memberId).toBeNull();
    expect(hit.author).toEqual({ id: "bob", name: "Bob", avatarId: null });
    expect((await search("carla", { q: "stove", from: "bob" })).body.results).toHaveLength(1);
    expect(JSON.stringify(hit)).not.toContain("@example");
  });

  it("anonymises it when the account itself is deleted", async () => {
    db.post("c1", "bob", "my stove, my rules");
    db.deleteAccount("bob");
    const { body } = await search("carla", { q: "stove" });
    expect(body.results[0].message.author).toBeNull();
    expect(body.results[0].message.member).toBeNull();
    expect((await search("carla", { q: "stove", from: "bob" })).body.results).toEqual([]);
  });
});
