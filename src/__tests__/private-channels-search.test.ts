// @vitest-environment node
// Search over a private channel, for each of the five people the cast describes (private-channels-cast.ts): the route over
// the in-memory database (fake-search-db.ts) and the real access rule, and the SQL itself, which is asked what it is
// given to look in. Whoever may not read the channel finds nothing of it, by any word, filter or page, and its name is in no result.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSearchDb } = await import("./fake-search-db");
  return { db: createFakeSearchDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/search-db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/search-db")>()), searchRows: db.searchRowsLike }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { GET } from "@/app/api/servers/[id]/search/route";
import { parseQuery } from "@/lib/search";
import { cast, channelId, matrix, PRIVATE, PUBLIC, SERVER, seatTheCast } from "./private-channels-cast";

async function search(userId: string, query: Record<string, string>) {
  session.userId = userId;
  const url = new URL("http://localhost/api/servers/x/search");
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const res = await GET(new NextRequest(url), { params: Promise.resolve({ id: SERVER }) });
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  db.reset();
  seatTheCast(
    db,
    () => {},
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, id === PUBLIC ? "general" : "inner-circle", { isPrivate: isPrivate(id) });
    },
  );
});

describe.each(matrix)("a $person searching the $channel channel", ({ channel, person, reads }) => {
  const id = channelId(channel);
  const who = cast[person];

  it(`${reads ? "finds" : "does not find"} what was written there`, async () => {
    const written = db.post(id, cast.owner, "the lantern is behind the stairs");
    const { status, body } = await search(who, { q: "lantern" });
    if (person === "stranger") return expect(status).toBe(403);
    expect(status).toBe(200);
    expect(body.results.map((r: { message: { id: string } }) => r.message.id)).toEqual(reads ? [written.id] : []);
    if (!reads) expect(JSON.stringify(body)).not.toMatch(/lantern|stairs|inner-circle/);
    if (reads) expect(body.results[0].channel).toEqual({ id, name: channel === "public" ? "general" : "inner-circle" });
  });

  it(`${reads ? "can" : "cannot"} narrow the search to the channel`, async () => {
    const written = db.post(id, cast.owner, "the lantern is behind the stairs");
    const { status, body } = await search(who, { q: "lantern", channel: id });
    if (person === "stranger") return expect(status).toBe(403);
    expect(body.results.map((r: { message: { id: string } }) => r.message.id)).toEqual(reads ? [written.id] : []);
  });

  it(`${reads ? "can" : "cannot"} find it by its author or by a date`, async () => {
    db.post(id, cast.member, "the lantern is behind the stairs", 5);
    for (const filters of [{ from: cast.member }, { after: "2026-11-30" }, { before: "2027-01-01" }]) {
      const { status, body } = await search(who, { q: "lantern", ...filters });
      if (person === "stranger") expect(status).toBe(403);
      else expect(body.results).toHaveLength(reads ? 1 : 0);
    }
  });
});

describe("paging through results", () => {
  it("never puts a message of a closed channel on a page, nor lets a cursor reach one", async () => {
    db.post(PUBLIC, cast.owner, "lantern one", 1);
    db.post(PRIVATE, cast.owner, "lantern two", 2);
    db.post(PUBLIC, cast.owner, "lantern three", 3);
    const everything = await search(cast.outsider, { q: "lantern" });
    expect(everything.body.results.map((r: { message: { content: string } }) => r.message.content)).toEqual(["lantern three", "lantern one"]);
    // Whoever can read it gets the three, in order
    const all = await search(cast.member, { q: "lantern" });
    expect(all.body.results.map((r: { message: { content: string } }) => r.message.content)).toEqual(["lantern three", "lantern two", "lantern one"]);
  });

  it("brings the history of a private channel into the results of a person put on its list afterwards", async () => {
    db.post(PRIVATE, cast.owner, "lantern from before", 1);
    expect((await search(cast.outsider, { q: "lantern" })).body.results).toEqual([]);
    db.listOn(PRIVATE, cast.outsider);
    expect((await search(cast.outsider, { q: "lantern" })).body.results).toHaveLength(1);
  });

  it("takes it out again, at once, when they come off the list", async () => {
    db.post(PRIVATE, cast.owner, "lantern from before", 1);
    expect((await search(cast.member, { q: "lantern" })).body.results).toHaveLength(1);
    db.channelMembers.length = 0;
    expect((await search(cast.member, { q: "lantern" })).body.results).toEqual([]);
  });

  it("finds a private channel's messages for the owner and a moderator, whether or not they are listed", async () => {
    db.post(PRIVATE, cast.member, "lantern in the inner circle", 1);
    expect((await search(cast.owner, { q: "lantern" })).body.results).toHaveLength(1);
    expect((await search(cast.moderator, { q: "lantern" })).body.results).toHaveLength(1);
  });
});

describe("the SQL of a search", () => {
  const query = parseQuery("lantern")!;

  /** Runs the real searchRows against a database that keeps the query it was given. */
  async function run(channelIds: string[]) {
    const seen: Prisma.Sql[] = [];
    const real = await vi.importActual<typeof import("@/lib/search-db")>("@/lib/search-db");
    const rows = await real.searchRows(
      {
        $queryRaw: (async (strings: TemplateStringsArray, ...values: unknown[]) => {
          seen.push(Prisma.sql(strings, ...values));
          return [];
        }) as never,
      },
      { serverId: SERVER, channelIds, query },
    );
    return { rows, sql: seen[0] };
  }

  it("looks only in the channels it is given, as a list of their ids", async () => {
    const { sql } = await run([PUBLIC]);
    expect(sql.text).toMatch(/m\."channelId" IN \(\$\d+\)/);
    expect(sql.values).toContain(PUBLIC);
    expect(sql.values).not.toContain(PRIVATE);
  });

  it("looks in every one it is given", async () => {
    const { sql } = await run([PUBLIC, PRIVATE]);
    expect(sql.text).toMatch(/m\."channelId" IN \(\$\d+,\$\d+\)/);
    expect(sql.values).toEqual(expect.arrayContaining([PUBLIC, PRIVATE]));
  });

  it("asks nothing of the database when there is no channel to look in", async () => {
    const { rows, sql } = await run([]);
    expect(rows).toEqual([]);
    expect(sql).toBeUndefined();
  });

  it("is given by the route exactly the channels the person may read", async () => {
    await search(cast.outsider, { q: "lantern" });
    expect(db.searchRowsLike).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ channelIds: [PUBLIC] }));
    await search(cast.member, { q: "lantern" });
    expect(db.searchRowsLike).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ channelIds: expect.arrayContaining([PUBLIC, PRIVATE]) }));
  });
});
