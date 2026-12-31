// @vitest-environment node
// A private channel through the typing route and the channel list, over an in-memory database (fake-social-db.ts) and the real access
// rule, for each of the five people the cast describes (private-channels-cast.ts). Whoever may not read the channel is told it is not
// there, in the very words used for a channel that was never made, and nothing they do in it is heard. The files of a channel are in
// e2ee-channel-routes.test.ts.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { resetTypingLimit } from "@/lib/realtime/typing-limit";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { POST as TYPING } from "@/app/api/servers/[id]/channels/[channelId]/typing/route";
import { GET as CHANNELS } from "@/app/api/servers/[id]/channels/route";
import { cast, channelId, matrix, PRIVATE, PUBLIC, SERVER, seatTheCast } from "./private-channels-cast";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const json = (method: string, body?: unknown) => ({ method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const request = (method = "GET", body?: unknown, url = "http://localhost/api") => new NextRequest(url, json(method, body));

let events: { event: RealtimeEvent }[];
let unsubscribe: () => void;

beforeEach(() => {
  db.reset();
  seatTheCast(
    db,
    () => db.addServer(SERVER, cast.owner),
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, { isPrivate: isPrivate(id) });
    },
  );
  resetTypingLimit();
  events = [];
  unsubscribe = subscribe(SERVER, (event) => events.push({ event }));
  session.userId = null;
});

afterEach(() => unsubscribe());

/** The body every route gives for a channel that does not exist, which is what a private channel is to someone it is closed to. */
const MISSING = { error: "Channel not found" };

/** What a person who may not read the channel gets: a stranger is not in the server at all and is told so, anyone else that the channel is missing. */
const refusal = (person: keyof typeof cast) => (person === "stranger" ? 403 : 404);

describe.each(matrix)("a $person using the $channel channel", ({ channel, person, reads }) => {
  it(`${reads ? "tells the channel they are typing" : "cannot tell the channel they are typing"}`, async () => {
    session.userId = cast[person];
    const type = (id: string) => TYPING(request("POST"), ctx({ id: SERVER, channelId: id }));
    const res = await type(channelId(channel));
    expect(res.status).toBe(reads ? 204 : refusal(person));
    if (!reads && person !== "stranger") {
      expect(await res.json()).toEqual(MISSING);
      expect(await (await type("no-such-channel")).json()).toEqual(MISSING);
    }
    expect(events.filter((e) => e.event.type === "typing")).toHaveLength(reads ? 1 : 0);
  });
});

describe("who hears what the routes publish", () => {
  const audienceOf = async (userId: string, channel: string) => {
    resetTypingLimit();
    events.length = 0;
    session.userId = userId;
    expect((await TYPING(request("POST"), ctx({ id: SERVER, channelId: channel }))).status).toBe(204);
    return (events[0].event as Extract<RealtimeEvent, { type: "typing" }>).audience;
  };

  it("is everyone for a public channel", async () => {
    expect(await audienceOf(cast.outsider, PUBLIC)).toBeNull();
  });

  it("is the owner, the moderators and the listed members for a private one while the encryption is off, and no one else", async () => {
    expect([...(await audienceOf(cast.member, PRIVATE))!].sort()).toEqual([cast.moderator, cast.member, cast.owner].sort());
  });

  it("is worked out when the event is made: a person put on the list afterwards hears the next one", async () => {
    expect(await audienceOf(cast.member, PRIVATE)).not.toContain(cast.outsider);
    db.channelMembers.push({ channelId: PRIVATE, memberId: `member-${cast.outsider}-${SERVER}` });
    expect(await audienceOf(cast.member, PRIVATE)).toContain(cast.outsider);
  });
});

describe("the channel list a person is sent", () => {
  it.each([
    ["owner", [PUBLIC, PRIVATE]],
    ["moderator", [PUBLIC, PRIVATE]],
    ["member", [PUBLIC, PRIVATE]],
    ["outsider", [PUBLIC]],
  ] as const)("holds for a %s the channels %j and carries each one's flag", async (person, expected) => {
    session.userId = cast[person];
    const res = await CHANNELS(request(), ctx({ id: SERVER }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.channels.map((c: { id: string }) => c.id).sort()).toEqual([...expected].sort());
    for (const c of body.channels) expect(c.isPrivate).toBe(c.id === PRIVATE);
  });

  it("is refused to a stranger, who is not in the server", async () => {
    session.userId = cast.stranger;
    expect((await CHANNELS(request(), ctx({ id: SERVER }))).status).toBe(403);
  });
});
