// @vitest-environment node
// The two server-rendered pages that read channels: a server's chat page (its channel list, a channel's own address)
// and the servers list. Run for each of the five people the cast
// describes (private-channels-cast.ts) over the real access rule and an in-memory database (fake-social-db.ts).
// The address of a private channel someone cannot read is a missing page, as for a channel that was never made.
import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  const { whereMatches } = await import("./fake-channel-access");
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
  // Nobody waits to be let in
  models.joinRequest = { groupBy: vi.fn(async () => []), count: vi.fn(async () => 0) };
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
  it.each(["owner", "moderator", "member", "outsider"] as const)("says nothing to the %s of the channels or of what is written in them", async (person) => {
    session.userId = cast[person];
    const { initialServers } = findProp(await ServersPage({ lang: "en" }), "initialServers") as { initialServers: Record<string, unknown>[] };
    expect(initialServers).toHaveLength(1);
    for (const key of ["last", "unread", "mentions", "channels"]) expect(initialServers[0], key).not.toHaveProperty(key);
    expect(JSON.stringify(initialServers)).not.toContain(PRIVATE);
  });
});
