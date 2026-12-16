import type { ChannelKind, Prisma } from "@prisma/client";
import type { RealtimeChannel, WireEvent } from "./bus";
import { sealedOnWire } from "../sealed-names";

/**
 * Channels on the wire and in the client's list. Pure functions, like merge.ts for messages: the list stays right
 * whichever of the fetched list and the stream's events arrives first, or twice.
 */

/** The row a query returns for a channel. */
interface ChannelRow {
  id: string;
  name: string;
  /** The sealed name of a channel of a server on end-to-end encryption; absent or null for any other. */
  nameSealed?: Uint8Array | null;
  position: number;
  topic?: string | null;
  /** Left off by a query that never read it, which is a public channel (the column's default). */
  isPrivate?: boolean;
  /** A row read before the column existed, or by a query that leaves it out, is a text channel. */
  kind?: ChannelKind;
  serverId: string;
  createdAt: Date;
}

/** How a query reads a server's channels: the order the list is shown in (see compareChannels). */
export const channelOrder = [
  { position: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.ChannelOrderByWithRelationInput[];

/** The shape of a channel on the wire: the same fields the channels routes return, the date as an ISO string. */
export function toRealtimeChannel(channel: ChannelRow): RealtimeChannel {
  return {
    id: channel.id,
    name: channel.name,
    ...(channel.nameSealed ? { nameSealed: sealedOnWire(channel.nameSealed)! } : {}),
    position: channel.position,
    topic: channel.topic ?? null,
    isPrivate: channel.isPrivate ?? false,
    kind: channel.kind ?? "TEXT",
    serverId: channel.serverId,
    createdAt: channel.createdAt.toISOString(),
  };
}

/** The order of the list: by position, then by the day the channel was made, then by id so two clients never disagree. */
export function compareChannels(a: RealtimeChannel, b: RealtimeChannel): number {
  if (a.position !== b.position) return a.position - b.position;
  const timeA = new Date(a.createdAt).getTime();
  const timeB = new Date(b.createdAt).getTime();
  if (timeA !== timeB) return timeA - timeB;
  return a.id.localeCompare(b.id);
}

/** The channel a server opens on: its first text channel, or the first channel when it has no text one. */
export function firstChannel<T extends { kind: ChannelKind }>(list: T[]): T | undefined {
  return list.find((c) => c.kind === "TEXT") ?? list[0];
}

/** The list in display order. */
export function sortChannels(list: RealtimeChannel[]): RealtimeChannel[] {
  return [...list].sort(compareChannels);
}

/**
 * The list after the channel with this id is moved to a place in it (counted from 0, clamped to the list), with the
 * channels numbered 0, 1, 2, ... in their new order. The channels route and the client's own list use this one rule,
 * so a move looks the same before and after the stream's events arrive. An unknown id leaves the list as it is.
 */
export function moveChannel(list: RealtimeChannel[], id: string, place: number): RealtimeChannel[] {
  const channel = list.find((c) => c.id === id);
  if (!channel) return list;
  const rest = list.filter((c) => c.id !== id);
  rest.splice(Math.max(0, Math.min(place, rest.length)), 0, channel);
  return rest.map((c, index) => (c.position === index ? c : { ...c, position: index }));
}

/**
 * Apply one stream event to the list of channels. Applying the same event twice gives the same list, and an event
 * that changes nothing returns the very same array, so React skips the render. Message events are not about the list.
 */
export function applyChannelEvent(list: RealtimeChannel[], event: WireEvent): RealtimeChannel[] {
  switch (event.type) {
    case "channel.created":
    case "channel.updated": {
      const known = list.find((c) => c.id === event.channel.id);
      if (known && sameChannel(known, event.channel)) return list;
      const others = known ? list.filter((c) => c !== known) : list;
      return sortChannels([...others, event.channel]);
    }

    case "channel.deleted":
      return list.some((c) => c.id === event.channel.id) ? list.filter((c) => c.id !== event.channel.id) : list;

    default:
      return list;
  }
}

function sameChannel(a: RealtimeChannel, b: RealtimeChannel): boolean {
  return a.name === b.name && a.nameSealed === b.nameSealed && a.position === b.position && a.topic === b.topic && a.isPrivate === b.isPrivate && a.kind === b.kind && a.createdAt === b.createdAt && a.serverId === b.serverId;
}
