// @vitest-environment node
// The data export (GET /api/user/export) over the real access rule: the export names no private channel the
// person does not read, and never shows the id that stands where a sealed name was. Run for each of the five people the cast describes (private-channels-cast.ts).
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session, extra } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  const { vi } = await import("vitest");
  const db = createFakeFilesDb();
  /** What the export asks of the person that the fake does not hold: their read markers. */
  const extra = {
    reads: [] as { memberId: string; channelId: string; lastReadAt: Date }[],
  };
  const models = db.prisma as unknown as { user: { findUnique: (args: { where: { id?: string } }) => Promise<Record<string, unknown> | null> } };
  const plain = models.user.findUnique;
  models.user.findUnique = vi.fn(async (args: { where: { id?: string } }) => {
    const found = await plain(args);
    if (!found || args.where.id === undefined) return found;
    const channelOf = (id: string) => db.channels.find((c) => c.id === id)!;
    const memberships = (found.memberships as Record<string, unknown>[]).map((m) => ({
      ...m,
      reads: extra.reads
        .filter((r) => r.memberId === m.id)
        .map((r) => ({ ...r, channel: { name: channelOf(r.channelId).name, nameSealed: channelOf(r.channelId).nameSealed } })),
    }));
    return { ...found, memberships };
  });
  return { db, session: { userId: null as string | null }, extra };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { GET as EXPORT } from "@/app/api/user/export/route";
import { cast, channelId, matrix, PRIVATE, PUBLIC, SERVER, seatTheCast } from "./private-channels-cast";

const NAMES = { public: "general", private: "inner-circle" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  extra.reads.length = 0;
  seatTheCast(
    { addUser: (id, name) => db.addUser(id, name ?? id), join: (u, s, r) => db.join(u, s, r), listOn: (c, u) => db.listOn(c, u) },
    () => db.addServer(SERVER, cast.owner),
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, id === PUBLIC ? NAMES.public : NAMES.private, { isPrivate: isPrivate(id) });
    },
  );
});

async function exportOf(userId: string) {
  session.userId = userId;
  const res = await EXPORT(new NextRequest("http://localhost/api/user/export"));
  return { status: res.status, body: await res.json() };
}

/** What the person has in the channel: a read marker and a file they uploaded. */
function fillChannel(id: string, userId: string) {
  const member = db.members.find((m) => m.userId === userId);
  if (!member) return;
  extra.reads.push({ memberId: member.id, channelId: id, lastReadAt: new Date("2026-12-14T10:05:00Z") });
  db.addAttachment({ id: `file-${id}-${userId}`, size: 12, uploaderId: userId, channelId: id, e2ee: true, e2eeSentAt: new Date("2026-12-14T10:01:00Z") });
}

describe.each(matrix)("the export of a $person who has been in the $channel channel", ({ channel, person, reads }) => {
  const id = channelId(channel);
  const who = cast[person];
  const name = NAMES[channel];

  it(`${reads ? "names" : "does not name"} the channel over the read marker and the file`, async () => {
    fillChannel(id, who);
    const { status, body } = await exportOf(who);
    expect(status).toBe(200);
    if (person === "stranger") return; // in no server, so nothing of the channel is theirs
    expect(body.readMarkers.map((r: { channelName: string }) => r.channelName)).toEqual(reads ? [name] : []);
    expect(body.attachments.map((f: { channelName: string | null }) => f.channelName)).toEqual([reads ? name : null]);
    if (!reads) expect(JSON.stringify(body)).not.toContain(name);
  });
});

describe("the export of a person who came off the list", () => {
  it("stops naming the channel from then on, and names it again if they are put back", async () => {
    fillChannel(PRIVATE, cast.member);
    expect((await exportOf(cast.member)).body.readMarkers).toHaveLength(1);
    db.channelMembers.length = 0;
    const gone = await exportOf(cast.member);
    expect(gone.body.readMarkers).toEqual([]);
    expect(gone.body.attachments.map((f: { channelName: string | null }) => f.channelName)).toEqual([null]);
    db.listOn(PRIVATE, cast.member);
    expect((await exportOf(cast.member)).body.readMarkers).toHaveLength(1);
  });

  it("names the channel of an owner or a moderator whether or not they are on the list", async () => {
    fillChannel(PRIVATE, cast.moderator);
    expect((await exportOf(cast.moderator)).body.readMarkers.map((r: { channelName: string }) => r.channelName)).toEqual([NAMES.private]);
  });

  it("does not carry the names of the channels of a person who sat in it before they were made a guest", async () => {
    fillChannel(PRIVATE, cast.moderator);
    db.members.find((m) => m.userId === cast.moderator)!.role = "GUEST";
    const { body } = await exportOf(cast.moderator);
    expect(body.readMarkers).toEqual([]);
  });
});

describe("the export of a person in a server on end-to-end encryption", () => {
  it("names the server and its channels with a placeholder everywhere, and never with the row's id that stands in the name column", async () => {
    // What the switch leaves: each row's own id as its name and the real name sealed
    const sealed = new Uint8Array(40).fill(7);
    const server = db.servers.find((s) => s.id === SERVER)!;
    Object.assign(server, { name: SERVER, nameSealed: sealed });
    for (const c of db.channels) Object.assign(c, { name: c.id, nameSealed: sealed });
    fillChannel(PUBLIC, cast.member);
    const { status, body } = await exportOf(cast.member);
    expect(status).toBe(200);
    expect(body.memberships.map((m: { serverName: string }) => m.serverName)).toEqual(["Encrypted server"]);
    expect(body.readMarkers.map((r: { serverName: string; channelName: string }) => [r.serverName, r.channelName])).toEqual([["Encrypted server", "Encrypted channel"]]);
    expect(body.attachments.map((f: { serverName: string; channelName: string }) => [f.serverName, f.channelName])).toEqual([["Encrypted server", "Encrypted channel"]]);
    // The ids still stand where an id belongs (serverId, the address of a file), and nowhere as a name
    const names = JSON.stringify(body, (key, value) => (/name$/i.test(key) && typeof value === "string" ? value : /name$/i.test(key) ? undefined : typeof value === "object" ? value : undefined));
    for (const id of [SERVER, PUBLIC, PRIVATE]) expect(names).not.toContain(id);
  });
});
