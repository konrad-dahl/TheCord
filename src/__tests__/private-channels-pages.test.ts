// @vitest-environment node
// The two server-rendered pages that read channels: a server's chat page (its channel list, the unread state, a channel's
// own address) and the servers list (the line under each server's name). Run for each of the five people the cast
// describes (private-channels-cast.ts) over the real access rule and an in-memory database (fake-social-db.ts).
// The address of a private channel someone cannot read is a missing page, as for a channel that was never made.
import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  const { whereMatches } = await import("./fake-channel-access");
  const { matches } = await import("./fake-chat-db");
  const { vi } = await import("vitest");
  const db = createFakeSocialDb();
  const models = db.prisma as unknown as Record<string, Record<string, unknown>>;
  const userOf = (id: string) => db.users.find((u) => u.id === id);

  // A membership as the pages ask for it: with the server, the channels it holds and, for each, whether this person is listed
  models.member.findMany = vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
    db.members
      .filter((m) => whereMatches(where, m))
      .map((m) => {
        const server = db.servers.find((s) => s.id === m.serverId)!;
        return {
          ...m,
          user: userOf(m.userId),
          reads: [],
          notifications: [],
          server: {
            ...server,
            inviteCode: server.id,
            description: null,
            iconId: null,
            _count: { members: db.members.filter((x) => x.serverId === server.id).length },
            channels: db.channels
              .filter((c) => c.serverId === server.id)
              .map((c) => ({ id: c.id, isPrivate: c.isPrivate ?? false, members: db.channelMembers.filter((cm) => cm.channelId === c.id && cm.memberId === m.id) })),
          },
        };
      }),
  );
  models.server.findUnique = vi.fn(async ({ where }: { where: { id: string } }) => {
    const server = db.servers.find((s) => s.id === where.id);
    if (!server) return null;
    return {
      ...server,
      inviteCode: server.id,
      description: null,
      iconId: null,
      members: db.members.filter((m) => m.serverId === server.id).map((m) => ({ ...m, user: userOf(m.userId) })),
    };
  });
  models.message.findFirst = vi.fn(async ({ where }: { where: { serverId: string; channelId: { in: string[] } } }) => {
    const found = db.messages
      .filter((m) => m.serverId === where.serverId && where.channelId.in.includes(m.channelId))
      .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime() || b.sequence - a.sequence)[0];
    if (!found) return null;
    const member = db.members.find((m) => m.id === found.memberId);
    return { ...found, member: member ? { user: userOf(member.userId) } : null };
  });
  // The unread counts: the messages that satisfy the where object the app sends, grouped by channel
  models.message.groupBy = vi.fn(async ({ where }: { where: unknown }) => {
    const counts = new Map<string, number>();
    for (const message of db.messages.filter((m) => matches(where, { mentions: [], ...m }))) counts.set(message.channelId, (counts.get(message.channelId) ?? 0) + 1);
    return [...counts].map(([channelId, count]) => ({ channelId, _count: { _all: count } }));
  });
  return { db, session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT ${path}`);
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  redirectToSignIn: vi.fn(),
}));
vi.mock("@/lib/terms", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/terms")>()), hasAcceptedTerms: () => true }));

import ServerChatPage from "@/site/pages/ServerChatPage";
import ServersPage from "@/site/pages/ServersPage";
import { cast, matrix, Person, PRIVATE, PUBLIC, SERVER, seatTheCast } from "./private-channels-cast";

/** The first element in a rendered tree that carries this prop. */
function findProp(node: unknown, prop: string): Record<string, unknown> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findProp(child, prop);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (prop in node.props) return node.props;
  return findProp(node.props.children, prop) ?? Object.values(node.props).map((v) => findProp(v, prop)).find(Boolean) ?? null;
}

const chat = (person: Person, channelId?: string) => {
  session.userId = cast[person];
  return ServerChatPage({ lang: "en", params: Promise.resolve({ id: SERVER, ...(channelId && { channelId }) }) });
};

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  seatTheCast(
    db,
    () => db.addServer(SERVER, cast.owner),
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, { isPrivate: isPrivate(id) });
    },
  );
});

describe("a channel's own address", () => {
  it.each(matrix.filter((row) => row.person !== "stranger"))("is $person's to open for the $channel channel: $reads", async ({ channel, person, reads }) => {
    const id = channel === "public" ? PUBLIC : PRIVATE;
    if (reads) {
      const props = findProp(await chat(person, id), "initialChannels")!;
      expect((props.initialChannels as { id: string }[]).map((c) => c.id)).toContain(id);
      expect(props.channelId).toBe(id);
    } else {
      await expect(chat(person, id)).rejects.toThrow("NOT_FOUND");
    }
  });

  it("is a missing page for the private channel and for a channel that was never made, alike", async () => {
    const closed = await chat("outsider", PRIVATE).catch((error: Error) => error.message);
    const never = await chat("outsider", "never-made").catch((error: Error) => error.message);
    expect(closed).toBe(never);
  });

  it("is, for a stranger, the page that says they have no access to the server, whatever the channel", async () => {
    const tree = await chat("stranger", PRIVATE);
    expect(isValidElement<{ className: string }>(tree) && tree.props.className).toBe("state-page");
    expect(findProp(tree, "initialChannels")).toBeNull();
  });
});

describe("the channels a chat page is given", () => {
  it.each([
    ["owner", [PUBLIC, PRIVATE]],
    ["moderator", [PUBLIC, PRIVATE]],
    ["member", [PUBLIC, PRIVATE]],
    ["outsider", [PUBLIC]],
  ] as const)("hold for the %s the channels %j, with their unread state", async (person, expected) => {
    db.post(PRIVATE, cast.owner, "in the inner circle");
    db.post(PUBLIC, cast.owner, "in the open");
    const props = findProp(await chat(person, PUBLIC), "initialChannels")!;
    expect((props.initialChannels as { id: string }[]).map((c) => c.id)).toEqual(expected);
    expect(Object.keys(props.initialUnread as object).sort()).toEqual([...expected].sort());
    expect(JSON.stringify(props.initialChannels).includes(PRIVATE)).toBe((expected as readonly string[]).includes(PRIVATE));
  });

  it("carries the roles of the members, which the access picker needs and the stranger never sees", async () => {
    const props = findProp(await chat("moderator", PUBLIC), "initialRoles")!;
    expect(props.initialRoles).toMatchObject({ [cast.owner]: "OWNER", [cast.moderator]: "MODERATOR", [cast.member]: "GUEST" });
  });

  it("goes, from the server's own address, to the first channel the person reads", async () => {
    // the private channel first in the list
    db.channels.reverse();
    db.channels.forEach((c, i) => (c.position = i));
    await expect(chat("member")).rejects.toThrow(`/${PRIVATE}`);
    await expect(chat("outsider")).rejects.toThrow(`/${PUBLIC}`);
  });
});

describe("the servers list", () => {
  const listFor = async (person: Person) => {
    session.userId = cast[person];
    const props = findProp(await ServersPage({ lang: "en" }), "initialServers")!;
    return props.initialServers as { id: string; unread: boolean; mentions: number; last: { text: string } | null }[];
  };

  it.each([
    ["owner", "a word in the inner circle"],
    ["moderator", "a word in the inner circle"],
    ["member", "a word in the inner circle"],
    ["outsider", "a word in the open"],
  ] as const)("shows the %s as the newest line %j", async (person, expected) => {
    db.post(PUBLIC, cast.owner, "a word in the open", { sentAt: new Date("2026-12-14T10:00:00Z") });
    db.post(PRIVATE, cast.owner, "a word in the inner circle", { sentAt: new Date("2026-12-14T11:00:00Z") });
    const [server] = await listFor(person);
    expect(server.last?.text).toBe(expected);
  });

  it("shows a guest who is not listed nothing of a server whose only messages are in the private channel", async () => {
    db.post(PRIVATE, cast.owner, "a word in the inner circle");
    const [server] = await listFor("outsider");
    expect(server.last).toBeNull();
    expect(server.unread).toBe(false);
    expect(server.mentions).toBe(0);
  });

  it("marks the server unread, and counts a mention, for the people who read the channel and for no one else", async () => {
    db.post(PRIVATE, cast.owner, `look <@${cast.member}>`, { mentions: [{ userId: cast.member }] });
    const forMember = (await listFor("member"))[0];
    expect([forMember.unread, forMember.mentions]).toEqual([true, 1]);
    const forOutsider = (await listFor("outsider"))[0];
    expect([forOutsider.unread, forOutsider.mentions]).toEqual([false, 0]);
  });
});
