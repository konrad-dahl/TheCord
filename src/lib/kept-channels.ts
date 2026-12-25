import type { ClientMessage } from "@/components/chat/ChatContainer";

/** What a workspace keeps of a channel it has shown, to show it again at once. */
export interface ChannelSnapshot {
  messages: ClientMessage[];
  pins: ClientMessage[];
  hasMore: boolean;
}

/** What the workspace on show drew when it was taken down: the messages in view, and the channel they belong to. */
export interface ShownMessages {
  channelId: string;
  messages: ClientMessage[];
}

export interface KeptChannels {
  snapshots: Record<string, ChannelSnapshot>;
  shown: ShownMessages | null;
  /** The channel whose page had arrived, with how far the person had read it then (the New divider's place). */
  opened: { channelId: string; readAt: string } | null;
}

/** How long a kept channel counts as seen a moment ago. */
export const KEPT_FOR_MS = 5 * 60_000;

/** How long a tap on a channel counts as the reason a new workspace is mounted. */
export const SWITCH_FOR_MS = 10_000;

// The server page for another channel's address mounts a new workspace, so what the old one held would be gone with it. It is
// handed over here, in the browser's memory only, by person and server, and dropped after KEPT_FOR_MS.
const kept = new Map<string, KeptChannels & { at: number; switching: { channelId: string; at: number } | null }>();

const keyOf = (userId: string, serverId: string) => `${userId}:${serverId}`;

/** Keep what a workspace holds, after every change in it. */
export function keepChannels(userId: string, serverId: string, value: KeptChannels, now = Date.now()) {
  if (Object.keys(value.snapshots).length === 0 && !value.shown) return;
  // Somebody else signed in in this tab: what the person before them read is not kept any longer
  for (const key of kept.keys()) if (!key.startsWith(`${userId}:`)) kept.delete(key);
  kept.set(keyOf(userId, serverId), { ...value, at: now, switching: kept.get(keyOf(userId, serverId))?.switching ?? null });
}

/** A tap on a channel: the page that follows is for it, so the page it fetched in the meantime can stand for the new workspace's own. */
export function noteSwitch(userId: string, serverId: string, channelId: string, now = Date.now()) {
  const key = keyOf(userId, serverId);
  const held = kept.get(key);
  if (held) kept.set(key, { ...held, switching: { channelId, at: now } });
}

/** What a workspace for this person and server starts with, when something was kept a moment ago. */
export function readKept(userId: string, serverId: string, now = Date.now()): KeptChannels | null {
  const value = kept.get(keyOf(userId, serverId));
  if (!value) return null;
  if (now - value.at > KEPT_FOR_MS) {
    kept.delete(keyOf(userId, serverId));
    return null;
  }
  const switched = value.switching && now - value.switching.at <= SWITCH_FOR_MS ? value.switching.channelId : null;
  return { snapshots: value.snapshots, shown: value.shown, opened: value.opened && value.opened.channelId === switched ? value.opened : null };
}

/** Forget everything kept: a clean start for a test. */
export function forgetKept() {
  kept.clear();
}
