/**
 * What the clients know about presence: the three states a dot shows, and how a member list is ordered by them.
 * Free of server code, so the browser can import it.
 */
export type PresenceState = "online" | "idle" | "offline";

/** A map of user id to state. A member with no entry has not been heard of, which reads as offline. */
export type PresenceMap = Record<string, PresenceState>;

/** The state a member shows: offline until the stream says otherwise. */
export function stateOf(map: PresenceMap, userId: string): PresenceState {
  return map[userId] ?? "offline";
}

/** Online and idle members sit above the offline ones; the order inside each half is the order given. */
export function onlineFirst<T>(items: T[], userIdOf: (item: T) => string, map: PresenceMap): T[] {
  const online = items.filter((item) => stateOf(map, userIdOf(item)) !== "offline");
  const offline = items.filter((item) => stateOf(map, userIdOf(item)) === "offline");
  return [...online, ...offline];
}

/** The map after one presence.changed. An unchanged state returns the very same map. */
export function applyPresence(map: PresenceMap, userId: string, state: PresenceState): PresenceMap {
  if (stateOf(map, userId) === state && (state !== "offline" || userId in map)) return map;
  return { ...map, [userId]: state };
}
