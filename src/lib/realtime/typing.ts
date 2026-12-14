/**
 * The client's picture of who is typing: per channel, a person mapped to when they started and when the signal runs
 * out. The stream's typing events feed it, a message from the person clears them at once, and a signal that is not
 * renewed expires after six seconds. Nothing about it is stored anywhere. Pure functions, like merge.ts and
 * unread.ts, so the same events give the same picture.
 */
export const TYPING_EXPIRES_MS = 6_000;
/** The least time between two typing signals from one member (the server refuses a faster one). */
export const TYPING_INTERVAL_MS = 3_000;

export type TypingMap = Record<string, Record<string, { since: number; until: number }>>;

/** The picture after a typing event: the person is typing in the channel until six seconds from now. */
export function noteTyping(map: TypingMap, channelId: string, userId: string, now: number): TypingMap {
  const channel = map[channelId] ?? {};
  const current = channel[userId];
  // A signal on top of a live one renews it and keeps the person's place in the line.
  const since = current && current.until > now ? current.since : now;
  return { ...map, [channelId]: { ...channel, [userId]: { since, until: now + TYPING_EXPIRES_MS } } };
}

/** The picture without this person in this channel: their message arrived. Nothing to clear returns the same map. */
export function clearTyping(map: TypingMap, channelId: string, userId: string): TypingMap {
  const channel = map[channelId];
  if (!channel || !(userId in channel)) return map;
  const rest = { ...channel };
  delete rest[userId];
  const next = { ...map, [channelId]: rest };
  if (Object.keys(rest).length === 0) delete next[channelId];
  return next;
}

/** The picture without the signals that have run out. Nothing to drop returns the same map. */
export function pruneTyping(map: TypingMap, now: number): TypingMap {
  let changed = false;
  const next: TypingMap = {};
  for (const [channelId, channel] of Object.entries(map)) {
    const live = Object.fromEntries(Object.entries(channel).filter(([, signal]) => signal.until > now));
    if (Object.keys(live).length !== Object.keys(channel).length) changed = true;
    if (Object.keys(live).length > 0) next[channelId] = live;
  }
  return changed ? next : map;
}

/** When the next signal runs out; null when nobody is typing. */
export function nextTypingExpiry(map: TypingMap): number | null {
  let earliest: number | null = null;
  for (const channel of Object.values(map)) {
    for (const { until } of Object.values(channel)) if (earliest === null || until < earliest) earliest = until;
  }
  return earliest;
}

/** Who is typing in a channel, the viewer left out, the one who started first named first. */
export function typersIn(map: TypingMap, channelId: string, viewerId: string, now: number): string[] {
  return Object.entries(map[channelId] ?? {})
    .filter(([userId, signal]) => userId !== viewerId && signal.until > now)
    .sort((a, b) => a[1].since - b[1].since)
    .map(([userId]) => userId);
}

/** The line under the composer: nothing, one name, two names, or "several people". */
export type TypingLine = { kind: "none" } | { kind: "one"; names: [string] } | { kind: "two"; names: [string, string] } | { kind: "several" };

export function typingLine(names: string[]): TypingLine {
  if (names.length === 0) return { kind: "none" };
  if (names.length === 1) return { kind: "one", names: [names[0]] };
  if (names.length === 2) return { kind: "two", names: [names[0], names[1]] };
  return { kind: "several" };
}
