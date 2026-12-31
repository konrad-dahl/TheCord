// An in-memory stand-in for the tables the voice routes touch: users, servers, members (with the moderator's voice
// mute), channels (with their kind) and the people in voice channels. It sits under the real rbac.ts, so the rules run
// as the app runs them, and it keeps the database's own rules: a person is in one voice channel at a time (userId is
// unique), and a row goes with its channel, its server and its account. The timeout, ban and audit tables come from
// fake-moderation-db.ts.
import { vi } from "vitest";
import { createFakeModeration } from "./fake-moderation-db";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function createFakeVoiceDb() {
  const users: Row[] = [];
  const servers: Row[] = [];
  const members: Row[] = [];
  const channels: Row[] = [];
  const voice: Row[] = [];
  // End-to-end encryption: the devices, the groups and which device is in which group
  const devices: Row[] = [];
  const groups: Row[] = [];
  const groupMembers: Row[] = [];
  let nextId = 1;
  let clock = Date.UTC(2026, 11, 15, 9, 0, 0);
  const tick = () => new Date((clock += 1000));

  const moderation = createFakeModeration();
  const userOf = (id: string) => users.find((u) => u.id === id);
  const channelOf = (id: string) => channels.find((c) => c.id === id);

  /** Whether a voice row satisfies a where object of the shapes the routes send. */
  const matches = (row: Row, where: Row = {}): boolean => {
    for (const [key, condition] of Object.entries(where)) {
      if (key === "OR") {
        if (!(condition as Row[]).some((clause) => matches(row, clause))) return false;
      } else if (key === "channel") {
        const channel = channelOf(row.channelId);
        const wanted = condition as Row;
        if (wanted.serverId !== undefined && channel?.serverId !== wanted.serverId) return false;
        if (wanted.server && servers.find((s) => s.id === channel?.serverId)?.ownerId !== wanted.server.ownerId) return false;
      } else if (condition instanceof Date) {
        if (row[key]?.getTime() !== condition.getTime()) return false;
      } else if (condition && typeof condition === "object" && "in" in condition) {
        if (!(condition as { in: unknown[] }).in.includes(row[key])) return false;
      } else if (row[key] !== condition) return false;
    }
    return true;
  };

  const withRelations = (row: Row, args: Row = {}) => ({
    ...row,
    ...(args.include?.channel || args.select?.channel ? { channel: { serverId: channelOf(row.channelId)?.serverId } } : {}),
    ...(args.include?.user
      ? { user: { memberships: members.filter((m) => m.userId === row.userId && m.serverId === (args.include.user.select.memberships.where.serverId)).map((m) => ({ id: m.id, role: m.role, voiceMuted: m.voiceMuted })) } }
      : {}),
  });

  const notFound = () => Object.assign(new Error("Record not found"), { code: "P2025" });

  const prisma = {
    ...moderation.models,
    // The people who are suspended now, with the call they are in: what the suspension's watch asks
    user: {
      findMany: async () =>
        users
          .filter((u) => u.suspendedAt && (!u.suspendedUntil || u.suspendedUntil > new Date()))
          .map((u) => ({ id: u.id, voice: voice.filter((v) => v.userId === u.id).map((v) => ({ channelId: v.channelId, channel: { serverId: channelOf(v.channelId)!.serverId } }))[0] ?? null })),
    },
    member: {
      // The staff in the audience of a private channel's events
      findMany: vi.fn(async ({ where }: { where: { serverId: string; role: { in: string[] } } }) =>
        members.filter((m) => m.serverId === where.serverId && where.role.in.includes(m.role)),
      ),
      findFirst: vi.fn(async ({ where }: { where: { userId: string; serverId: string } }) => {
        const member = members.find((m) => m.userId === where.userId && m.serverId === where.serverId);
        return member ? { ...member, server: servers.find((s) => s.id === member.serverId), user: userOf(member.userId) } : null;
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const member = members.find((m) => m.id === where.id);
        return member ? { ...member, user: userOf(member.userId) } : null;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(members.find((m) => m.id === where.id)!, data)),
      // A removed membership takes nothing else with it here; the route cleans up the voice row afterwards
      deleteMany: vi.fn(async ({ where }: { where: { id: string; serverId: string } }) => {
        const index = members.findIndex((m) => m.id === where.id && m.serverId === where.serverId);
        if (index === -1) return { count: 0 };
        members.splice(index, 1);
        return { count: 1 };
      }),
    },
    server: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => servers.find((s) => s.id === where.id) ?? null),
    },
    channel: {
      // The audience of a channel's events: a private channel here has no listed guest
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const channel = channelOf(where.id);
        return channel ? { serverId: channel.serverId, isPrivate: channel.isPrivate, members: [] } : null;
      }),
      findMany: vi.fn(async ({ where }: { where: { serverId?: string; kind?: string } }) =>
        channels.filter((c) => (where.serverId === undefined || c.serverId === where.serverId) && (where.kind === undefined || c.kind === where.kind)).map((c) => ({ ...c, members: [] })),
      ),
      findFirst: vi.fn(async ({ where }: { where: Row }) =>
        channels.find((c) => c.id === where.id && (where.serverId === undefined || c.serverId === where.serverId) && (where.kind === undefined || c.kind === where.kind)) ?? null,
      ),
    },
    channelMember: {
      findUnique: vi.fn(async () => null),
    },
    e2eeDevice: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => devices.find((d) => matches(d, where)) ?? null),
    },
    e2eeGroupMember: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const { group, ...own } = where;
        return groupMembers.find((m) => matches(m, own) && (!group || groups.some((g) => g.id === m.groupId && matches(g, group)))) ?? null;
      }),
    },
    voiceParticipant: {
      findUnique: vi.fn(async (args: { where: { userId: string } }) => {
        const row = voice.find((r) => r.userId === args.where.userId);
        return row ? withRelations(row, args) : null;
      }),
      findFirst: vi.fn(async (args: { where: Row }) => {
        const row = voice.find((r) => matches(r, args.where));
        return row ? withRelations(row, args) : null;
      }),
      findMany: vi.fn(async (args: { where: Row }) =>
        voice
          .filter((r) => matches(r, args.where))
          .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.id.localeCompare(b.id))
          .map((r) => withRelations(r, args)),
      ),
      upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: Row; update: Row }) => {
        const found = voice.find((r) => r.userId === where.userId);
        if (found) return Object.assign(found, update);
        if (!channelOf(create.channelId)) throw Object.assign(new Error("Foreign key constraint failed"), { code: "P2003" });
        const row = { id: `voice-${nextId++}`, muted: false, deafened: false, ...create };
        voice.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const found = voice.find((r) => matches(r, where));
        if (!found) throw notFound();
        return Object.assign(found, data);
      }),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        const hit = voice.filter((r) => matches(r, where));
        for (const row of hit) voice.splice(voice.indexOf(row), 1);
        return { count: hit.length };
      }),
    },
    $transaction: vi.fn(async (work: unknown) =>
      typeof work === "function" ? (work as (tx: unknown) => Promise<unknown>)(prisma) : Promise.all(work as Promise<unknown>[]),
    ),
  };

  return {
    moderation,
    prisma,
    users,
    servers,
    members,
    channels,
    voice,
    devices,
    groups,
    groupMembers,
    reset() {
      for (const table of [users, servers, members, channels, voice, devices, groups, groupMembers, moderation.timeouts, moderation.bans, moderation.audit]) table.length = 0;
    },
    addUser(id: string, name: string | null = id) {
      users.push({ id, name, email: `${id}@example.test`, avatarId: null });
    },
    addServer(id: string, ownerId: string, isRestricted = false) {
      servers.push({ id, ownerId, isRestricted, name: id });
    },
    addChannel(id: string, serverId: string, kind: "TEXT" | "VOICE" = "TEXT", isPrivate = false) {
      channels.push({ id, serverId, name: id, kind, isPrivate, position: channels.length, createdAt: tick() });
    },
    /** A device of a person, in no group. */
    addDevice(id: string, userId: string, revokedAt: Date | null = null) {
      devices.push({ id, userId, revokedAt });
    },
    /** A device put into a server's group, made on the first call; `over` makes it another kind of group. */
    addToGroup(deviceId: string, userId: string, serverId: string, over: Row = {}) {
      const wanted = { serverId, channelId: null, closedAt: null, ...over };
      let group = groups.find((g) => matches(g, wanted));
      if (!group) groups.push((group = { id: `group-${nextId++}`, ...wanted }));
      groupMembers.push({ groupId: group.id, deviceId, userId });
    },
    join(userId: string, serverId: string, role = "GUEST") {
      members.push({ id: `member-${userId}-${serverId}`, userId, serverId, role, voiceMuted: false, createdAt: tick() });
    },
    /** A person already in a voice channel. */
    enter(userId: string, channelId: string, extra: Row = {}) {
      voice.push({ id: `voice-${nextId++}`, userId, channelId, muted: false, deafened: false, joinedAt: tick(), ...extra });
    },
  };
}
