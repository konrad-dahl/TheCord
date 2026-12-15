// @vitest-environment node
// A private channel through the message routes, over an in-memory database (fake-social-db.ts) and the real access rule:
// listing, the window around a message, sending, editing, deleting, reacting and typing, for each of the five people
// the cast describes (private-channels-cast.ts). Whoever may not read the channel is told it is not there, in the very
// words used for a channel that was never made, and nothing they send is stored or published.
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

import { GET as LIST, POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { PATCH as EDIT, DELETE as REMOVE } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { POST as REACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/route";
import { DELETE as UNREACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/[emoji]/route";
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

const sendBody = (content = "hello") => ({ clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1 });

describe.each(matrix)("a $person using the $channel channel", ({ channel, person, reads }) => {
  const id = channelId(channel);
  const who = cast[person];
  const as = () => {
    session.userId = who;
  };
  const params = (extra: Record<string, string> = {}) => ctx({ id: SERVER, channelId: id, ...extra });

  it(`${reads ? "lists" : "cannot list"} its messages`, async () => {
    const written = db.post(id, cast.owner, "the plan is under the stairs");
    as();
    const res = await LIST(request(), params());
    const body = await res.json();
    if (reads) {
      expect(res.status).toBe(200);
      expect(body.messages.map((m: { id: string }) => m.id)).toEqual([written.id]);
    } else {
      expect(res.status).toBe(refusal(person));
      expect(JSON.stringify(body)).not.toContain("stairs");
      if (person !== "stranger") expect(body).toEqual(MISSING);
    }
  });

  it(`${reads ? "opens" : "cannot open"} the window around a message`, async () => {
    const written = db.post(id, cast.owner, "the plan is under the stairs");
    as();
    const res = await LIST(request("GET", undefined, `http://localhost/api?around=${written.id}`), params());
    const body = await res.json();
    expect(res.status).toBe(reads ? 200 : refusal(person));
    if (!reads) expect(JSON.stringify(body)).not.toContain("stairs");
  });

  it(`${reads ? "sends" : "cannot send"} a message, and it is ${reads ? "stored and published" : "neither stored nor published"}`, async () => {
    as();
    const res = await SEND(request("POST", sendBody("a new message")), params());
    expect(res.status).toBe(reads ? 201 : refusal(person));
    expect(db.messages.filter((m) => m.channelId === id)).toHaveLength(reads ? 1 : 0);
    expect(events.filter((e) => e.event.type === "message.created")).toHaveLength(reads ? 1 : 0);
    if (!reads && person !== "stranger") expect(await res.json()).toEqual(MISSING);
  });

  it(`${reads ? "edits" : "cannot edit"} their own message`, async () => {
    // The message is theirs: a person taken off a channel wrote it while they could read it
    const mine = db.post(id, who, "first words");
    as();
    const res = await EDIT(request("PATCH", { content: "second words" }), params({ messageId: mine.id }));
    expect(res.status).toBe(reads ? 200 : 404);
    expect(db.messages.find((m) => m.id === mine.id)!.content).toBe(reads ? "second words" : "first words");
    expect(events.filter((e) => e.event.type === "message.updated")).toHaveLength(reads ? 1 : 0);
  });

  it(`${reads ? "deletes" : "cannot delete"} their own message`, async () => {
    const mine = db.post(id, who, "first words");
    as();
    const res = await REMOVE(request("DELETE"), params({ messageId: mine.id }));
    expect(res.status).toBe(reads ? 200 : 404);
    expect(db.messages.some((m) => m.id === mine.id)).toBe(!reads);
    expect(events.filter((e) => e.event.type === "message.deleted")).toHaveLength(reads ? 1 : 0);
  });

  it(`${reads ? "reacts" : "cannot react"}, and ${reads ? "takes the reaction back" : "cannot take one back"}`, async () => {
    const message = db.post(id, cast.owner, "react to this");
    as();
    const added = await REACT(request("POST", { emoji: "👍" }), params({ messageId: message.id }));
    expect(added.status).toBe(reads ? 201 : refusal(person));
    expect(db.reactions).toHaveLength(reads ? 1 : 0);

    // A reaction that was there before the person lost the channel stays put: they cannot touch it
    if (!reads) db.reactions.push({ id: "r-old", messageId: message.id, userId: who, emoji: "🎉", createdAt: new Date() });
    const removed = await UNREACT(request("DELETE"), params({ messageId: message.id, emoji: reads ? "👍" : "🎉" }));
    expect(removed.status).toBe(reads ? 200 : refusal(person));
    expect(db.reactions).toHaveLength(reads ? 0 : 1);
  });

  it(`${reads ? "tells the channel they are typing" : "cannot tell the channel they are typing"}`, async () => {
    as();
    const res = await TYPING(request("POST"), params());
    expect(res.status).toBe(reads ? 204 : refusal(person));
    expect(events.filter((e) => e.event.type === "typing")).toHaveLength(reads ? 1 : 0);
  });
});

describe("an owner or a moderator removing someone else's message", () => {
  it("works in a private channel the moderator is not listed on, and not for a guest who is not listed", async () => {
    const theirs = db.post(PRIVATE, cast.member, "something to remove");
    session.userId = cast.moderator;
    expect((await REMOVE(request("DELETE", { reason: "off topic" }), ctx({ id: SERVER, channelId: PRIVATE, messageId: theirs.id }))).status).toBe(200);

    const again = db.post(PRIVATE, cast.member, "something else to remove");
    session.userId = cast.outsider;
    const refused = await REMOVE(request("DELETE", { reason: "off topic" }), ctx({ id: SERVER, channelId: PRIVATE, messageId: again.id }));
    expect(refused.status).toBe(404);
    expect(db.messages.some((m) => m.id === again.id)).toBe(true);
  });
});

describe("who hears what the routes publish", () => {
  const send = async (userId: string, channel: string) => {
    session.userId = userId;
    const res = await SEND(request("POST", sendBody("for the channel")), ctx({ id: SERVER, channelId: channel }));
    expect(res.status).toBe(201);
  };

  it("is everyone for a public channel", async () => {
    await send(cast.outsider, PUBLIC);
    expect(events.map((e) => ({ type: e.event.type, audience: (e.event as { audience: unknown }).audience }))).toEqual([{ type: "message.created", audience: null }]);
  });

  it("is the owner, the moderators and the listed members for a private one, and no one else", async () => {
    await send(cast.member, PRIVATE);
    const created = events.find((e) => e.event.type === "message.created")!.event as Extract<RealtimeEvent, { type: "message.created" }>;
    expect([...created.audience!].sort()).toEqual([cast.moderator, cast.member, cast.owner].sort());
    expect(created.audience).not.toContain(cast.outsider);
    expect(created.audience).not.toContain(cast.stranger);
  });

  it("is worked out when the message is saved: a person put on the list afterwards is not sent the events of before", async () => {
    await send(cast.member, PRIVATE);
    db.channelMembers.push({ channelId: PRIVATE, memberId: `member-${cast.outsider}-${SERVER}` });
    const first = events[0].event as Extract<RealtimeEvent, { type: "message.created" }>;
    expect(first.audience).not.toContain(cast.outsider);
    await send(cast.member, PRIVATE);
    const second = events[1].event as Extract<RealtimeEvent, { type: "message.created" }>;
    expect(second.audience).toContain(cast.outsider);
  });
});

describe("members added later see the history", () => {
  it("lists every message of the channel for someone put on the list after they were written", async () => {
    db.post(PRIVATE, cast.owner, "before one");
    db.post(PRIVATE, cast.member, "before two");

    session.userId = cast.outsider;
    expect((await LIST(request(), ctx({ id: SERVER, channelId: PRIVATE }))).status).toBe(404);

    db.channelMembers.push({ channelId: PRIVATE, memberId: `member-${cast.outsider}-${SERVER}` });
    const res = await LIST(request(), ctx({ id: SERVER, channelId: PRIVATE }));
    expect(res.status).toBe(200);
    expect((await res.json()).messages.map((m: { content: string }) => m.content).sort()).toEqual(["before one", "before two"]);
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
