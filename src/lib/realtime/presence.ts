import { prisma } from "@/lib/prisma";
import { publish as publishToBus, type RealtimeEvent } from "./bus";
import type { PresenceState } from "./presence-state";

export type { PresenceState } from "./presence-state";

/**
 * Presence: who is connected right now, held in this process next to the bus and never written to the database.
 *
 * A member is online while at least one of their stream connections (to any server) is open and its tab is visible.
 * When every open tab is hidden they stay online for five minutes and then turn idle. When the last connection closes
 * they stay as they were for a short grace, so a reload does not flicker them offline, and then turn offline. A
 * visible tab brings them back to online at once.
 *
 * Every change is published as presence.changed to each server the member belongs to. Like the bus this lives in one
 * process: with more than one instance each would know only its own connections.
 */

/** How long a member whose last connection closed still counts as connected: a reload reconnects well inside it. */
export const OFFLINE_GRACE_MS = 5_000;
/** How long every tab can stay hidden before the member turns idle. */
export const IDLE_AFTER_MS = 5 * 60_000;

interface Connection {
  /** The tab it belongs to: a tab's visibility applies to all its connections. */
  tabId: string;
}

interface Entry {
  connections: Map<string, Connection>;
  /** What each tab last said about itself. A tab that never said is visible. */
  hiddenTabs: Set<string>;
  state: PresenceState;
  idleTimer?: ReturnType<typeof setTimeout>;
  graceTimer?: ReturnType<typeof setTimeout>;
}

export interface PresenceDeps {
  /** The servers this person belongs to: where a change of their presence is announced. */
  serversOf: (userId: string) => Promise<string[]>;
  publish: (serverId: string, event: RealtimeEvent) => void;
}

export function createPresence(deps: PresenceDeps) {
  const entries = new Map<string, Entry>();
  /** What was last announced for each person; a person not in it was last announced offline. */
  const announced = new Map<string, PresenceState>();

  const timer = (fn: () => void, ms: number) => {
    const handle = setTimeout(fn, ms);
    // A pending timer must not keep the process alive.
    (handle as { unref?: () => void }).unref?.();
    return handle;
  };

  /**
   * Announce the person's state as it is when the servers are known. Reading it after the lookup, and skipping what
   * was already announced, keeps two quick changes from arriving in the wrong order.
   */
  function announce(userId: string): void {
    void deps
      .serversOf(userId)
      .then((serverIds) => {
        const state = stateOf(userId);
        if ((announced.get(userId) ?? "offline") === state) return;
        if (state === "offline") announced.delete(userId);
        else announced.set(userId, state);
        for (const serverId of serverIds) deps.publish(serverId, { type: "presence.changed", userId, state });
      })
      .catch((error) => console.error("Presence announce failed:", error));
  }

  function setState(userId: string, entry: Entry, state: PresenceState): void {
    if (entry.state === state) return;
    entry.state = state;
    announce(userId);
  }

  const isVisible = (entry: Entry) => [...entry.connections.values()].some((c) => !entry.hiddenTabs.has(c.tabId));

  /** Bring the state in line with the connections: online with a visible tab, otherwise on its way to idle. */
  function settle(userId: string, entry: Entry): void {
    if (entry.connections.size === 0) return;
    if (isVisible(entry)) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
      setState(userId, entry, "online");
    } else if (entry.state === "online" && !entry.idleTimer) {
      entry.idleTimer = timer(() => {
        entry.idleTimer = undefined;
        if (entries.get(userId) === entry && entry.connections.size > 0 && !isVisible(entry)) setState(userId, entry, "idle");
      }, IDLE_AFTER_MS);
    }
  }

  function stateOf(userId: string): PresenceState {
    return entries.get(userId)?.state ?? "offline";
  }

  return {
    stateOf,

    /** The state of each of these people, for the stream's first frames. */
    snapshot(userIds: string[]): { userId: string; state: PresenceState }[] {
      return userIds.map((userId) => ({ userId, state: stateOf(userId) }));
    },

    /** A stream connection opened. It belongs to a tab, which is visible unless it has said it is not. */
    connect(userId: string, connectionId: string, tabId: string): void {
      let entry = entries.get(userId);
      if (!entry) {
        entry = { connections: new Map(), hiddenTabs: new Set(), state: "offline" };
        entries.set(userId, entry);
      }
      clearTimeout(entry.graceTimer);
      entry.graceTimer = undefined;
      entry.connections.set(connectionId, { tabId });
      // Coming back from idle (or from offline) with a visible tab is online; a hidden tab leaves idle where it is.
      if (entry.state === "offline") setState(userId, entry, isVisible(entry) ? "online" : "idle");
      else settle(userId, entry);
    },

    /** A stream connection closed. The last one starts the grace; the others leave the state to the tabs that remain. */
    disconnect(userId: string, connectionId: string): void {
      const entry = entries.get(userId);
      const closed = entry?.connections.get(connectionId);
      if (!entry || !closed) return;
      entry.connections.delete(connectionId);
      // What a tab said about itself is forgotten with its last connection.
      if (![...entry.connections.values()].some((c) => c.tabId === closed.tabId)) entry.hiddenTabs.delete(closed.tabId);
      if (entry.connections.size > 0) {
        settle(userId, entry);
        return;
      }
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
      entry.graceTimer = timer(() => {
        entry.graceTimer = undefined;
        if (entries.get(userId) !== entry || entry.connections.size > 0) return;
        entries.delete(userId);
        entry.state = "offline";
        announce(userId);
      }, OFFLINE_GRACE_MS);
    },

    /** A tab came to the front or went to the back. It only counts for a person who is connected. */
    setTabVisible(userId: string, tabId: string, visible: boolean): void {
      const entry = entries.get(userId);
      if (!entry) return;
      if (visible) entry.hiddenTabs.delete(tabId);
      else entry.hiddenTabs.add(tabId);
      settle(userId, entry);
    },

    /** Forget everything: for tests. */
    reset(): void {
      for (const entry of entries.values()) {
        clearTimeout(entry.idleTimer);
        clearTimeout(entry.graceTimer);
      }
      entries.clear();
      announced.clear();
    },
  };
}

/** The user ids of a server's members. */
export async function memberUserIds(serverId: string): Promise<string[]> {
  const members = await prisma.member.findMany({ where: { serverId }, select: { userId: true } });
  return members.map((m) => m.userId);
}

// Held on globalThis like the bus, so every route bundle shares one picture of who is connected.
const globalForPresence = globalThis as unknown as { thecordPresence?: ReturnType<typeof createPresence> };
export const presence = (globalForPresence.thecordPresence ??= createPresence({
  serversOf: async (userId) => {
    const memberships = await prisma.member.findMany({ where: { userId }, select: { serverId: true } });
    return memberships.map((m) => m.serverId);
  },
  publish: publishToBus,
}));
