import type { MemberRole } from "@prisma/client";
import { roleCanModerate } from "./moderation";

/** The most messages a channel can hold pinned at once. */
export const PIN_LIMIT = 50;

/** Who pins and unpins: the owner and the moderators. A guest reads the pins and changes none. */
export function canPinMessages(role: MemberRole): boolean {
  return roleCanModerate(role);
}

/** Whether a channel with this many pins takes one more. */
export function hasRoomForPin(pinned: number): boolean {
  return pinned < PIN_LIMIT;
}

/** Thrown inside the pin transaction when the channel already holds PIN_LIMIT pins, so nothing is written. */
export class PinLimitError extends Error {
  constructor() {
    super("The channel holds the most pinned messages");
  }
}

/** Thrown inside the pin transaction when the message was deleted since it was looked up. */
export class PinTargetGoneError extends Error {
  constructor() {
    super("Message not found");
  }
}

/** The two ends of a pin on the wire: a message with a time is pinned. */
export function isPinned(message: { pinnedAt?: string | null }): boolean {
  return Boolean(message.pinnedAt);
}

/**
 * The list of a channel's pins after one change: a message that was pinned joins it (or replaces its older copy), one that
 * was unpinned or deleted leaves it. The most recently pinned comes first, as the pins route answers. The same event twice
 * gives the same list.
 */
export function withPinChange<M extends { id: string; pinnedAt?: string | null }>(pins: M[], message: M): M[] {
  const rest = pins.filter((pin) => pin.id !== message.id);
  if (!isPinned(message)) return rest.length === pins.length ? pins : rest;
  return [message, ...rest].sort((a, b) => (b.pinnedAt as string).localeCompare(a.pinnedAt as string) || b.id.localeCompare(a.id));
}
