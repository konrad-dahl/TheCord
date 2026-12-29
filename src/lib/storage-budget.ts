import { prisma } from "@/lib/prisma";
import { MAX_BYTES_PER_SERVER, MAX_BYTES_PER_USER } from "@/lib/attachments";

/**
 * How many bytes of files a person and a server hold. The totals are sums over the `Attachment` rows, read from the
 * database every time, so they cannot drift from the files: a row that goes (a deleted upload, a message, a channel, a
 * server, a conversation or an account, by the cascades) gives its bytes back with no bookkeeping of its own.
 */

/** The answers the budgets give; the Swedish text of each is in the dictionary's error list. */
export const USER_BUDGET_REACHED = "You have reached your limit for stored files. Delete some to upload more";
export const SERVER_BUDGET_REACHED = "This server has reached its limit for stored files";
export const DISK_ALMOST_FULL = "Uploads are paused because the server is almost out of disk space. Try again later";

export interface Usage {
  /** Bytes of every file this person uploaded. */
  user: number;
  /** Bytes of the files in this server's channels; null for a file in a conversation, which has no server. */
  server: number | null;
}

/** The bytes in use by this person and, for a channel's file, by its server. */
export async function storageUsed(uploaderId: string, serverId: string | null): Promise<Usage> {
  const [user, server] = await Promise.all([
    prisma.attachment.aggregate({ where: { uploaderId }, _sum: { size: true } }),
    serverId ? prisma.attachment.aggregate({ where: { channel: { serverId } }, _sum: { size: true } }) : null,
  ]);
  return { user: user._sum.size ?? 0, server: server ? (server._sum.size ?? 0) : null };
}

/** How many more bytes each budget takes, never below zero. */
export function remaining(used: Usage): { user: number; server: number } {
  return {
    user: Math.max(0, MAX_BYTES_PER_USER - used.user),
    server: used.server === null ? Infinity : Math.max(0, MAX_BYTES_PER_SERVER - used.server),
  };
}

/** The refusal text for a file of `size` bytes that does not fit, or null when it fits. The person's own budget is told first. */
export function budgetRefusal(used: Usage, size: number): string | null {
  const left = remaining(used);
  if (size > left.user) return USER_BUDGET_REACHED;
  if (size > left.server) return SERVER_BUDGET_REACHED;
  return null;
}

// One process serves the app (see docs/engineering.md), so a promise chain per key is enough to make "read the totals, then
// write the row" one step for the people and the server it is about. Held on globalThis like the other in-process state.
const globalForBudget = globalThis as unknown as { thecordBudgetLocks?: Map<string, Promise<unknown>> };
const tails: Map<string, Promise<unknown>> = (globalForBudget.thecordBudgetLocks ??= new Map());

/** Runs `work` after whatever else holds `key` in this process. */
export async function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = tails.get(key) ?? Promise.resolve();
  const run = before.then(work, work);
  const tail = run.catch(() => undefined);
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
}

/**
 * Runs `work` with this person's and this server's totals held still against other uploads of the same person or
 * server in this process. The locks are always taken person first, then server, so two uploads cannot wait on each other.
 */
export function withBudgetLock<T>(uploaderId: string, serverId: string | null, work: () => Promise<T>): Promise<T> {
  const inner = serverId ? () => withLock(`server:${serverId}`, work) : work;
  return withLock(`user:${uploaderId}`, inner);
}
