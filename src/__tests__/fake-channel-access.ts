// The tables behind canReadChannel for the in-memory databases of the route tests: channels that are public or private
// and the members listed on a private one, answering the queries lib/channel-access.ts sends (a channel by id, with or
// without its server; a server's channels with the listing of one member; the audience of an event). A fake adds these
// models to its own and keeps the rows in the arrays it already holds, so a route test runs the real access rule.
import { vi } from "vitest";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface ChannelMemberRow {
  channelId: string;
  memberId: string;
}

/** Whether a row satisfies the where objects the access helpers send: equality, in, notIn, not, AND and OR. */
export function whereMatches(where: Row | undefined, row: Row): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Row[]).some((c) => whereMatches(c, row));
    if (key === "AND") return (condition as Row[]).every((c) => whereMatches(c, row));
    const value = row[key];
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      const c = condition as { in?: unknown[]; notIn?: unknown[]; not?: unknown };
      if (c.in !== undefined) return c.in.includes(value);
      if (c.notIn !== undefined) return !c.notIn.includes(value);
      if (c.not !== undefined) return value !== c.not;
      throw new Error(`fake db: unsupported condition on ${key}`);
    }
    return value === condition;
  });
}

export function createChannelAccessModels(tables: { channels: Row[]; members: Row[]; channelMembers: ChannelMemberRow[] }) {
  const { channels, members, channelMembers } = tables;
  const listed = (channelId: string, memberId?: string) =>
    channelMembers.filter((cm) => cm.channelId === channelId && (memberId === undefined || cm.memberId === memberId));
  const userOf = (memberId: string) => members.find((m) => m.id === memberId)?.userId;

  /** A channel row as a query with this select or include would get it: a flag that was never set is a public channel. */
  const shape = (channel: Row, select?: Row, include?: Row): Row => {
    const base = { ...channel, isPrivate: channel.isPrivate ?? false };
    const asksMembers = Boolean(select?.members ?? include?.members);
    const memberArgs = (select?.members ?? include?.members) as { where?: { memberId?: string }; select?: Row } | undefined;
    const full = asksMembers
      ? {
          ...base,
          members: listed(channel.id, memberArgs?.where?.memberId).map((cm) => ({
            memberId: cm.memberId,
            // the form the audience asks for: the person behind the membership
            member: { userId: userOf(cm.memberId) },
          })),
        }
      : base;
    return select ? Object.fromEntries(Object.keys(select).map((key) => [key, full[key]])) : full;
  };

  return {
    channel: {
      findFirst: vi.fn(async ({ where, select, include }: { where: Row; select?: Row; include?: Row }) => {
        const found = channels.find((c) => whereMatches(where, c));
        return found ? shape(found, select, include) : null;
      }),
      findUnique: vi.fn(async ({ where, select, include }: { where: { id: string }; select?: Row; include?: Row }) => {
        const found = channels.find((c) => c.id === where.id);
        return found ? shape(found, select, include) : null;
      }),
      findMany: vi.fn(async ({ where, select, include }: { where?: Row; select?: Row; include?: Row }) =>
        channels.filter((c) => whereMatches(where, c)).map((c) => shape(c, select, include)),
      ),
      count: vi.fn(async ({ where }: { where?: Row } = {}) => channels.filter((c) => whereMatches(where, c)).length),
    },
    channelMember: {
      findUnique: vi.fn(async ({ where }: { where: { channelId_memberId: ChannelMemberRow } }) =>
        channelMembers.find((cm) => cm.channelId === where.channelId_memberId.channelId && cm.memberId === where.channelId_memberId.memberId) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: { channelId: string } }) =>
        listed(where.channelId).map((cm) => ({ ...cm, member: { userId: userOf(cm.memberId) } })),
      ),
      deleteMany: vi.fn(async ({ where }: { where: { channelId: string; memberId?: { notIn: string[] } } }) => {
        let count = 0;
        for (let i = channelMembers.length - 1; i >= 0; i--) {
          const cm = channelMembers[i];
          if (cm.channelId === where.channelId && !(where.memberId?.notIn ?? []).includes(cm.memberId)) {
            channelMembers.splice(i, 1);
            count++;
          }
        }
        return { count };
      }),
      createMany: vi.fn(async ({ data }: { data: ChannelMemberRow[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const row of data) {
          if (channelMembers.some((cm) => cm.channelId === row.channelId && cm.memberId === row.memberId)) continue;
          channelMembers.push({ channelId: row.channelId, memberId: row.memberId });
          count++;
        }
        return { count };
      }),
    },
  };
}
