/**
 * Reactions as the clients hold them: one group per emoji, with the people who used it. The server builds the groups
 * from the Reaction rows (`groupReactions` in public-user.ts) and the clients keep them current from the stream's
 * `reaction.added` and `reaction.removed` events with the two functions below. A person is `{ id, name }`, the public
 * shape: no email address is ever part of a reaction.
 */
import type { PublicUser } from "./public-user";

export interface ReactionGroup {
  emoji: string;
  count: number;
  /** Who reacted with it, in the order they did, by display name. */
  users: PublicUser[];
}

/** The groups with this person added to the emoji's group (a group of its own at the end if it is new). Adding twice changes nothing. */
export function withReaction(groups: readonly ReactionGroup[], emoji: string, user: PublicUser): ReactionGroup[] {
  const group = groups.find((g) => g.emoji === emoji);
  if (!group) return [...groups, { emoji, count: 1, users: [user] }];
  if (group.users.some((u) => u.id === user.id)) return groups as ReactionGroup[];
  const users = [...group.users, user];
  return groups.map((g) => (g === group ? { emoji, count: users.length, users } : g));
}

/** The groups without this person's reaction; a group nobody is left in disappears. Removing what is not there changes nothing. */
export function withoutReaction(groups: readonly ReactionGroup[], emoji: string, userId: string): ReactionGroup[] {
  const group = groups.find((g) => g.emoji === emoji);
  if (!group || !group.users.some((u) => u.id === userId)) return groups as ReactionGroup[];
  const users = group.users.filter((u) => u.id !== userId);
  if (users.length === 0) return groups.filter((g) => g !== group);
  return groups.map((g) => (g === group ? { emoji, count: users.length, users } : g));
}

/** Whether this person is among those who reacted with the emoji. */
export function hasReacted(groups: readonly ReactionGroup[], emoji: string, userId: string): boolean {
  return groups.some((g) => g.emoji === emoji && g.users.some((u) => u.id === userId));
}
